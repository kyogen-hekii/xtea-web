import {
  fail,
  wire,
  normalizedNativeFields as normalized,
  normalizeFieldValue,
  normalizeNativeFieldValue,
  validateScreenFieldValue,
  validateBatchFieldConstraints,
  boundValue,
  boundNativeValue,
  keyCondition,
  validateNativeReferences as validateReferences,
  missingReferenceValue,
  validateNativeUniqueKeys as validateUniqueKeys,
  preflightDeleteGraph,
  guardDelete,
} from './application-record-values';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  DatabaseSync,
  type SQLInputValue,
  type SQLOutputValue,
  type StatementSync,
} from 'node:sqlite';
import {
  primaryKey,
  DEFAULT_LIST_PAGE_SIZE,
  unpadChar,
  referenceProblems,
  referenceFetchedFields,
  referenceDependencyFields,
  nativeReferenceOrder,
  scriptIdentifiers,
  autoNumberId,
  sourceField,
  promptCall,
  promptParameters,
  promptResult,
  recordPromptFunction,
  optionTokens,
  filterInitialValue,
  isLongTransfer,
  detailKeyMapping,
  functionFixedWhere,
  functionKeyFields,
  reportReadTable,
  type HeaderDetailReportBlock,
  type ReportDefinition,
  recordButtons,
  recordTabs,
  recordInput,
  nativeBinaryType,
  nativeXf200ByteaCompanionSource,
  validByteaExtension,
  recordFieldVisible,
  recordZipPredecessor,
  recordInternalValue,
  driverPromptTrim,
  javaDoubleString,
  nativeTextFieldInternalValue,
  javaNumericInput,
  sqlTemporalDigits,
  isSqlDate,
  recordInputError,
  recordScalarError,
  recordAutoDetailField,
  optionArgument,
  buttonDefinitions,
  disabledButtonNumbers,
  headerRestrictions,
  screenStructureLayout,
  headerButtons,
  headerCallTarget,
  headerLinkedCall,
  headerDetailAutoList,
  headerDetailDeferred,
  headerInitialReadCount,
  headerRowCheckbox,
  headerRowCall,
  headerRowColumns,
  headerRowMode,
  headerRowReturn,
  headerRowsReturn,
  headerRowSources,
  type AppRecord,
  type AppFieldState,
  type AppPage,
  type ModelDocument,
  type ModelTable,
  type ModelField,
  type ModelFunction,
  type ModelDetail,
  type ScreenField,
  type RecordValues,
  type RecordWrite,
  type AggregateWrite,
  type AppAggregate,
  type ScriptParameters,
  type RecordDialog,
  type FieldChoiceMap,
  type HeaderDialog,
  type HeaderReadDialog,
  type ScriptDialog,
  type ExecuteQuery,
  type AddRowList,
  type AggregateAdditionDraft,
  type AggregateAdditionInput,
  type AggregateAdditionState,
  type AggregateAddedRow,
  type ExecutionReply,
} from '@xtea/model';
import { assertMainWrite, physicalTable, quoteIdentifier as quote } from './application-store';
import {
  referenceTable,
  runtimeReadProjection,
  runtimeTableFields,
  assertRuntimeReadFields,
  referenceScopeFields,
} from './application-reference-table';
import { comparableSqlValue } from './application-physical-values';
import {
  boundRuntimePreparation,
  runtimeApplication,
  runtimeSession,
  restoreRuntimeSession,
  sessionApi,
  UnresolvedUserAttribute,
} from './application-session';
import { runtimeFunction } from './application-preparation';
import { saveFilterValues } from './application-filter-history';
import {
  RuleExecution,
  directRecordRules,
  type InsertKeySelector,
  type RuleScriptError,
  isOrdinaryScriptFault,
  withOwnedReadRules,
  withRules,
  type SyncReadEnding,
  type SyncReadOwner,
  type SyncReadResult,
  type SyncOwnedActionResult,
  type SyncOwnedLease,
} from './application-rule-execution';
import { runRuleSteps, runRuleStepsAsync, type RuleSteps } from './application-rule-steps';
import { aggregateRowAddition, type AggregateRowAddition } from './application-row-addition';
import { hasRuleEvent, matchesRuleEvent, unsupportedRulePhase } from './application-rule-events';
import {
  aggregateOperations,
  ruleReferencePhases,
  type OwnedAggregateApproval,
  type OwnedAggregateApprovalReply,
} from '@xtea/model';
import { validateReturnMap } from './application-argument-contracts';
import {
  FieldValidationError,
  StorageError,
  isTerminalHostError,
  terminalHostError,
} from './errors';
import { beginNumberingPreview, numberingChanges } from './numbering-journal';
import { closeDatabase, endTransaction, onTransactionRollback, transaction } from './sqlite';
import { sqlitePath } from './sqlite-path';
import { bindSqlNativeFunctions } from './sql-native-functions';
import { bindCredentialSqlPolicy, credentialSqlRules } from './connection-sql-policy';
import {
  compileQuery,
  referenceKeyFields,
  validateOfferedFilterValue,
  type RuntimeQuery,
} from './application-query';
import {
  LIST_READ_SCAN_LIMIT,
  LIST_READ_SCAN_BUDGET_MS,
  ListReadSnapshot,
  listReadRows,
} from './application-list-read-snapshot';
import { listReadScanClock } from './application-list-scan-clock';
import { selectEvaluated, selectEvaluatedSteps } from './application-evaluated-query';
import { compileFixedWhere, FIXED_WHERE_ALIAS } from './application-fixed-where';
import { compileReferencePredicate } from './application-reference-predicate';
import { automaticNumbers } from './application-numbering';
import { automaticDetailNumber } from './application-detail-numbering';
import {
  assertTransactionCheckpointAllowed,
  beginTransactionPreview,
  bindTransactionTrial,
} from './application-transaction-preview';
import { RegisteredOfferProjection } from './application-offer-projection';
import { OwnerClose } from './application-owner-close';
import { authorizeConnection } from './connection-authorization';
import { operatorStatementTurn } from './application-table-operator';
import { TableEvaluators } from './application-table-evaluator';
import type { WorkspaceCommitReceipt, WorkspaceMergeConflict } from './application-workspace-port';
import type {
  ApplicationTransactionCoordinator,
  TransactionOwner,
  TransactionCheckpointOutcome,
} from './application-transaction-coordinator';
import {
  numberTransferRoot,
  type MapTransfer,
  type MapTransferRoots,
} from './application-map-transfer';
import { fieldChoices, tableFieldChoices, validateFieldChoices } from './application-field-options';
import {
  RECORD_LIST_CANDIDATE_LIMIT_MESSAGE,
  recordListCandidates,
} from './application-record-controls';
import { systemVariant } from './application-system-variants';
import { filterPromptLists as preparePromptLists } from './application-prompt-list';
import { reportDetailReadValue, reportReadValue } from './application-report-values';
import {
  acceptedHeaderKeys,
  headerKeyDialogFields,
  headerKeyFields,
  headerKeySqlValue,
  HEADER_KEY_EMPTY,
  HEADER_KEY_GUIDE,
  HEADER_KEY_NOT_FOUND,
  initializedHeaderSearchValue,
  NullHeaderKey,
  suppliedHeaderKeys,
} from './application-header-key-input';

/** The original XF300 frame holds 20 detail arrays; a larger definition fails like the original. */
const MAX_DETAIL_TABS = 20;

function context(db: DatabaseSync, functionId: string) {
  const active = runtimeApplication(db);
  const fn = runtimeFunction(active.document, functionId, boundRuntimePreparation(db));
  if (!fn) throw new StorageError('機能が見つかりません。', 404);
  const table = active.document.tables.find((item) => item.id === fn.table);
  if (!table) fail('使用するテーブルが見つかりません。');
  if (!['XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'].includes(fn.type))
    fail('この機能タイプはまだ汎用実行に対応していません: ' + fn.type);
  // Resolve routed snapshots, or explicitly refuse unrouted primary tables,
  // before query/report read rules can cause side effects.
  if (table.attributes.DB) {
    if (['XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF390'].includes(fn.type))
      referenceTable(db, active.document, table);
    else
      throw new StorageError(
        'サブDB ' + table.attributes.DB + ' / ' + table.id + ' の実行は未対応です。',
        422,
      );
  }
  if (['XF300', 'XF310', 'XF390'].includes(fn.type))
    for (const detail of fn.details) {
      const source = active.document.tables.find((item) => item.id === detail.table);
      if (!source) continue; // The function definition validator reports missing tables.
      if (source.attributes.DB) {
        // XF310 runs BU phases while loading, so refuse its remote write target
        // before the header's BR/BU rules; read-only XF300/XF390 are routed.
        if (fn.type === 'XF310') assertMainWrite(db, active.document.id, source, 'XF310 detail');
        referenceTable(db, active.document, source);
      }
      // XF310 membership follows the detail's transitive reference graph.
      // Resolve its remote dependencies before the header's BR/BU can run.
      const visited = new Set<string>([source.id]);
      const preflight = (current: ModelTable) => {
        for (const ref of current.references) {
          const target = active.document.tables.find((item) => item.id === ref.target);
          if (!target) {
            if (fn.type === 'XF310') fail('参照先がありません: ' + ref.target);
            continue;
          }
          if (visited.has(target.id)) continue;
          visited.add(target.id);
          if (target.attributes.DB) referenceTable(db, active.document, target);
          if (fn.type === 'XF310') preflight(target);
        }
      };
      preflight(source);
    }
  const referenceErrors = referenceProblems(active.document, table).filter(
    (problem) => problem.severity === 'error',
  );
  if (referenceErrors.length) fail(referenceErrors.map((problem) => problem.message).join('\n'));
  for (const ref of table.references) {
    const target = active.document.tables.find((item) => item.id === ref.target)!;
    if (target.attributes.DB) referenceTable(db, active.document, target);
    compileReferencePredicate(db, target, ref, active.document);
  }
  if (
    fn.fields
      .concat(['XF310', 'XF390'].includes(fn.type) ? [] : fn.columns, fn.filters)
      .some((field) => !sourceField(active.document, table, field.source))
  )
    fail('この機能に存在しない項目が指定されています。設計を確認してください。');
  for (const item of [...fn.fields, ...fn.columns, ...fn.filters]) {
    const resolved = sourceField(active.document, table, item.source);
    if (resolved) assertRuntimeReadFields(db, active.document, resolved.table, [resolved.field.id]);
  }
  return {
    ...active,
    fn,
    table: { ...table, fields: runtimeTableFields(db, active.document, table) },
  };
}
export function applicationFilterMetadata(db: DatabaseSync, functionId: string, parameters = '') {
  const { document, fn, table } = context(db, functionId);
  if (!['XF100', 'XF110'].includes(fn.type)) fail('一覧以外の検索条件は準備できません。');
  // Compile the same validated filters used by applicationList, but never SELECT candidate rows
  // or run BR/AR rules. KUBUN choices read only their configured choice table.
  return {
    ...filterPreparation(db, document, table, fn, parameters),
    fieldChoices: screenChoices(db, document, table, fn),
  };
}
function filterPreparation(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  parameters: string,
) {
  try {
    const prepared = compileQuery(db, document, table, fn, { parameters });
    return {
      filterDefaults: prepared.filterDefaults,
      filterPromptLists: prepared.filterPromptLists,
    };
  } catch (error) {
    // An editable unresolved default is recoverable in the held selector. Keep the diagnostic
    // visible but do not substitute an empty value, nor bypass locked/hidden filter validation.
    if (
      error instanceof UnresolvedUserAttribute &&
      fn.filters.some(
        (filter) =>
          filter.options.includes('USER_ATTRIBUTE:') &&
          !/(?:^|,)(?:NON_EDITABLE|NO_EDIT|HIDDEN)(?:,|$)/.test(filter.options),
      ) &&
      !fn.filters.some(
        (filter) =>
          filter.options.includes('USER_ATTRIBUTE:') &&
          /(?:^|,)(?:NON_EDITABLE|NO_EDIT|HIDDEN)(?:,|$)/.test(filter.options),
      )
    )
      return {
        filterDefaults: {} as Record<string, string>,
        filterPromptLists: preparePromptLists(db, document, table, fn),
        diagnostic: error.message,
      };
    throw error;
  }
}
export function applicationFieldOptions(db: DatabaseSync, functionId: string, parameters = '') {
  const { document, fn, table, revision } = context(db, functionId);
  const filterMetadata = ['XF100', 'XF110'].includes(fn.type)
    ? applicationFilterMetadata(db, functionId, parameters)
    : undefined;
  return {
    revision,
    ...(filterMetadata ? { filterMetadata } : {}),
    header: filterMetadata?.fieldChoices ?? screenChoices(db, document, table, fn),
    details: Object.fromEntries(
      fn.details.map((detail) => {
        const target = document.tables.find((table) => table.id === detail.table);
        if (!target) fail('明細テーブルが見つかりません: ' + detail.table);
        return [detail.id, screenChoices(db, document, target, detailFunction(fn, detail))];
      }),
    ),
  };
}
function screenChoices(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
) {
  return tableFieldChoices(
    db,
    document,
    table,
    // Prompt filters already have source-precedence-aware, indexed candidates. A filter-only
    // field must not trigger the display/edit control's different VALUES/KUBUN/BOOLEAN order.
    // Keep fields/columns (and ordinary filters) here so their existing choices remain intact.
    [
      ...fn.fields,
      ...fn.columns,
      ...fn.filters.filter(
        (filter) => !optionTokens(filter.options).some((token) => /^PROMPT_LIST[012]$/.test(token)),
      ),
    ].map((field) => field.source),
    fn.filters
      .filter((filter) =>
        optionTokens(filter.options).some((token) => /^PROMPT_LIST[012]$/.test(token)),
      )
      .map((filter) => filter.source),
    fn.type === 'XF200',
  );
}
function revision(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  row: Record<string, SQLOutputValue>,
  tokenStatement?: StatementSync,
): string {
  const key = JSON.stringify(
    primaryKey(table).map((id) =>
      wire(row[id], table.fields.find((field) => field.id === id)?.type === 'CHAR'),
    ),
  );
  // A list cursor prepares this once, but reads each token live. Never memoize
  // values: preceding row rules may write records/revisions during the read.
  const token =
    (
      tokenStatement ??
      db.prepare(
        'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
      )
    ).get(document.id, table.id, key)?.token ?? '';
  return createHash('sha256')
    .update(JSON.stringify([Object.entries(row).map(([key, value]) => [key, wire(value)]), token]))
    .digest('hex');
}
function record(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  row: Record<string, SQLOutputValue>,
  tokenStatement?: StatementSync,
): AppRecord {
  const values = Object.fromEntries(
    runtimeTableFields(db, document, table).map((field) => [
      field.id,
      wire(row[field.id], field.type === 'CHAR'),
    ]),
  );
  return {
    key: Object.fromEntries(primaryKey(table).map((id) => [id, values[id]!])),
    revision: revision(db, document, table, row, tokenStatement),
    values,
  };
}
/** Check a retained XF100 offer against current storage without rerunning its read rules. */
export function currentApplicationRevision(
  db: DatabaseSync,
  functionId: string,
  key: RecordValues,
): string | undefined {
  const { document, table, fn } = context(db, functionId);
  try {
    return revision(db, document, table, rawRecord(db, document, table, key, fn));
  } catch (error) {
    if (error instanceof StorageError && error.status === 404) return undefined;
    throw error;
  }
}

/** XFTableOperator's local generated SELECT logs a missing primary relation
 * and supplies no rows. Do not absorb SQL/compiler, transport or other errors. */
function generatedRelationRead<T>(
  rules: RuleExecution | undefined,
  table: ModelTable,
  physical: string,
  read: () => T,
): T | undefined {
  try {
    return read();
  } catch (error) {
    if (
      !rules?.onGeneratedReadFailure ||
      table.attributes.DB ||
      !(error instanceof Error) ||
      !('errcode' in error) ||
      error.errcode !== 1 ||
      error.message !== 'no such table: ' + physical
    )
      throw error;
    rules.logGeneratedReadFailure(error);
  }
}

/** Provenance is recorded at the generated statement boundary, not inferred
 * from guest errors or metadata, authorization and ownership checks. */
export class ReportStatementReadError extends Error {}

function reportStatementRead<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    // SQLITE_ERROR is the ordinary statement error. Do not absorb interrupted,
    // busy, authorization, connection, resource or previously marked faults.
    if (isTerminalHostError(error)) throw error;
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ERR_SQLITE_ERROR' &&
      'errcode' in error &&
      error.errcode === 1
    )
      throw new ReportStatementReadError(error.message, { cause: error });
    throw error;
  }
}

class RecordReadMiss extends StorageError {
  constructor() {
    super('レコードが見つかりません。', 404);
  }
}

function rawRecord(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  key: RecordValues,
  fn?: ModelFunction,
  lookupKeys?: string[],
  readRules?: RuleExecution,
  reportRead = false,
  bindLookup = boundValue,
) {
  if (lookupKeys && Object.keys(key).length !== lookupKeys.length)
    fail('レコードのキーを確認してください。');
  const condition = lookupKeys
    ? {
        sql: lookupKeys.map((id) => quote(id) + ' = ?').join(' AND '),
        params: lookupKeys.map((id) => (key[id] == null ? null : bindLookup(table, id, key[id]!))),
      }
    : keyCondition(table, key);
  const fixed = compileFixedWhere(
    db,
    table,
    fn ? functionFixedWhere(fn) : '',
    FIXED_WHERE_ALIAS,
    undefined,
    document,
  );
  const routed =
    fn &&
    ['XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF390'].includes(fn.type) &&
    table.attributes.DB;
  const physical = routed ? '' : physicalTable(db, document.id, table.id);
  const from = routed ? referenceTable(db, document, table) : quote(physical);
  const projection = runtimeReadProjection(db, document, table);
  const select = () => {
    const statement = db.prepare(
      'SELECT ' +
        projection +
        ' FROM ' +
        from +
        ' AS ' +
        quote(FIXED_WHERE_ALIAS) +
        ' WHERE (' +
        condition.sql +
        ')' +
        (fixed.sql ? ' AND (' + fixed.sql + ')' : '') +
        (lookupKeys ? ' LIMIT 2' : ''),
    );
    statement.setReadBigInts(true);
    return lookupKeys
      ? statement.all(...condition.params, ...fixed.params)
      : [statement.get(...condition.params, ...fixed.params)];
  };
  const rows = reportRead
    ? reportStatementRead(select)
    : generatedRelationRead(readRules, table, physical, select);
  if (!rows?.[0]) throw new RecordReadMiss();
  if (rows.length > 1) fail('機能のキーでレコードを一意に選択できません。');
  return rows[0];
}
const SKIP_READ_ROW = Symbol('read row excluded before reference stages');
/** Ambient headers cannot replace a row's primary/reference fields with the same source ID. */
function nonlocalValues(document: ModelDocument, table: ModelTable, values: RecordValues) {
  return Object.fromEntries(
    Object.entries(values).filter(([source]) => !sourceField(document, table, source)),
  );
}
/** Include hidden and virtual reference fields in the initialized binding set. */
function initializeReferenceFields(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  scope: RecordValues,
) {
  for (const reference of table.references) {
    for (const field of referenceScopeFields(db, document, table, reference)) {
      const source = (reference.alias || reference.target) + '.' + field.id;
      if (!Object.hasOwn(scope, source)) scope[source] = null;
    }
  }
}
function references(...args: Parameters<typeof referenceSteps>): RecordValues {
  return runRuleSteps(args[1], referenceSteps(...args));
}
/** XF100:6016–6075 / XF110:5688–5747. Use native SQL solely as a cache
 * identity when the authorized bound predicate has that source spelling.
 * Web-only predicates and conversions without an equivalent literal use a
 * separate bound identity; no rendered data is ever sent to SQLite. */
function nativeListReferText(
  target: ModelTable,
  columns: string[],
  keys: string[],
  sourceFields: ModelField[],
  values: (string | null)[],
  params: SQLInputValue[],
) {
  const simpleId = /^[A-Za-z_][A-Za-z_0-9]*$/;
  if (
    target.id !== target.id.toUpperCase() ||
    ![target.id, ...columns, ...keys].every((id) => simpleId.test(id))
  )
    return;
  const terms: string[] = [];
  for (const [index, key] of keys.entries()) {
    const value = values[index],
      param = params[index],
      type = sourceFields[index]?.type;
    // An empty component in a composite key may bind differently from Java's
    // default zero / empty date. Do not alias those different statements.
    if (value == null || value === '' || param == null) return;
    let literal: string | undefined;
    if (type && ['INTEGER', 'SMALLINT', 'BIGINT'].includes(type)) {
      if (typeof param === 'bigint' || Number.isSafeInteger(param)) literal = String(param);
    } else if (type && ['FLOAT', 'DOUBLE', 'DOUBLE PRECISION', 'REAL'].includes(type)) {
      const number = Number(value);
      if (typeof param === 'number' && Number.isFinite(number) && number === param)
        literal = javaDoubleString(number);
    } else if (
      type &&
      ['CHAR', 'VARCHAR', 'TEXT', 'LONG VARCHAR', 'DATE', 'TIMESTAMP', 'DATETIME'].includes(type)
    ) {
      // Native passes through already-doubled quotes. Such input is not
      // equivalent to binding the string verbatim, so don't share it.
      if (typeof param === 'string' && !value.includes("''") && !value.includes('\0'))
        literal = "'" + value.replaceAll("'", "''") + "'";
    }
    if (literal === undefined) return;
    terms.push(key + '=' + literal);
  }
  return `select ${columns.join(',')} from ${target.id} where ${terms.join(' and ')}`;
}

function* referenceSteps(
  db: DatabaseSync | undefined,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  values: RecordValues,
  fn?: ModelFunction,
  ambient: RecordValues = {},
  event = 'AR',
  previous?: RecordValues,
  scopeWrites?: RecordValues,
  reuse?: RecordValues,
  previousScope?: RecordValues,
  retained = false,
  checkErrors = true,
  selectedAt?: (scope: RecordValues, alias?: string) => boolean,
  assignedSources: string[] = [],
  terminalEmpty = true,
  onValidationStage?: (scope: RecordValues, phase?: string) => void,
  deferredSources: string[] = [],
  validateReferenceStages = false,
  initialRecordReferences = false,
  observeRuleBody?: () => () => void,
  reportRead = false,
): RuleSteps<RecordValues> {
  const view = <T>(read: (db: DatabaseSync) => T) => rules.listReadView(db, read);
  const detailOwner =
    fn?.type === 'XF310' &&
    table.id !== document.functions.find((item) => item.id === fn.id)?.table;
  const result: RecordValues = Object.assign(reuse ?? {}, {
    ...(detailOwner ? nonlocalValues(document, table, ambient) : ambient),
    ...Object.fromEntries(
      Object.entries(values).map(([key, value]) => [table.id + '.' + key, value]),
    ),
  });
  const run = function* (phase: string): RuleSteps<void> {
    if (!fn) return;
    const input = Object.fromEntries(
      table.fields.map((field) => [field.id, result[table.id + '.' + field.id] ?? null]),
    );
    const output = yield [
      table,
      fn,
      input,
      event,
      phase,
      previous,
      result,
      scopeWrites,
      false,
      undefined,
      false,
      observeRuleBody,
    ];
    for (const [key, value] of Object.entries(output)) result[table.id + '.' + key] = value;
    onValidationStage?.(result, phase);
  };
  // XF390 initializes references before BR, not here or after BR(alias).
  if (fn?.type !== 'XF390') view((db) => initializeReferenceFields(db, document, table, result));
  if (fn && !retained) {
    rules.initialize(table, values, result, previous, previousScope);
    if (event === 'BC' && !previous) rules.initializeOldForCreate(result, table);
  }
  // XF310:6806–6817 resets non-detail current columns before BU/BC BR(),
  // including a previously previewed BC row. Initial AR,BU, removed-row BD and
  // setup-only BC previews (with AddRowList seeds) do not run countErrors.
  // Only this row's reference sources reset, never shared header cells or
  // physical detail columns, oldValue or identity.
  if (detailOwner && validateReferenceStages && (event === 'BU' || event === 'BC'))
    rules.initializeCurrentNulls(
      result,
      table.references.flatMap((reference) => {
        const alias = reference.alias || reference.target;
        if (alias === table.id) return [];
        return view((db) => referenceScopeFields(db, document, table, reference)).map(
          (field) => alias + '.' + field.id,
        );
      }),
    );
  if (assignedSources.length) rules.markDetailInputs(result, assignedSources);
  // Only column guest objects are marked; XF300 headers and XF310 detail cells
  // keep their distinct read/snapshot semantics in ScriptField.load.
  if (fn && event.split(',').includes('AR'))
    rules.markColumnRead(
      result,
      table.fields.filter((field) => !field.virtual).map((field) => table.id + '.' + field.id),
      table.fields.map((field) => table.id + '.' + field.id),
    );
  yield* run('BR()');
  if (selectedAt && !selectedAt(result)) throw SKIP_READ_ROW;
  let rejectedAfterReference = false;
  for (const reference of table.references) {
    const target = document.tables.find((item) => item.id === reference.target);
    if (!target) fail('参照先が見つかりません: ' + reference.target);
    const referenceFields = view((db) => referenceScopeFields(db, document, table, reference));
    const predicate = db && compileReferencePredicate(db, target, reference, document);
    const keys = referenceKeyFields(reference, target);
    if (keys.length !== reference.fields.length || !keys.length)
      fail('結合キーの対応を確認してください。');
    yield* run('BR(' + (reference.alias || reference.target) + ')');
    // SubList:1105–1157 reads existing BU references before assigning generated
    // links. Defer only missing-target validation, never a successful read/AR.
    const deferMissing = reference.fields.some((id) =>
      deferredSources.includes(id.includes('.') ? id : table.id + '.' + id),
    );
    // XF200 clears the reference fields after BR(alias), including virtual fields.
    // Primary-table virtual values set by BR are retained by the primary DB load.
    if (fn?.type === 'XF200' || fn?.type === 'XF290')
      for (const field of referenceFields) {
        const source = (reference.alias || reference.target) + '.' + field.id;
        if (
          !fn?.fields.some(
            (item) => item.source === source && optionTokens(item.options).includes('PROMPT_LIST'),
          )
        )
          result[source] = null;
      }
    // XF290 clears through the component setter, not a raw DB NULL load:
    // Empty INTEGER exposes internal zero, FLOAT formats zero, DATE NULL is a no-op.
    if (fn?.type === 'XF290')
      rules.applyFilterReflection(
        result,
        Object.fromEntries(
          referenceFields.map((field) => [
            (reference.alias || reference.target) + '.' + field.id,
            null,
          ]),
        ),
      );
    // XF290:1646 binds source components' internal strings after BR(alias),
    // never their raw persistence text or public numeric getter boxes.
    const referenceSources = reference.fields.map((id) =>
      id.includes('.') ? id : table.id + '.' + id,
    );
    const keyValues = ['XF290', 'XF390'].includes(fn?.type ?? '')
      ? rules.reportValues(result, referenceSources)
      : result;
    const referenceValues = referenceSources.map((source) => keyValues[source] ?? null);
    // XF200's isKeyNullable/isKeyNull are independent predicates on the composite key.
    const nullableKey = reference.fields.some(
      (id) =>
        sourceField(document, table, id.includes('.') ? id : table.id + '.' + id)?.field.nullable,
    );
    // XF290:1680–1688 delegates to each retained component's isNull(). In
    // particular INTEGER 0 is null, but FLOAT Decimal=2 internal "0.00" is not.
    const reportNulls = ['XF290', 'XF390'].includes(fn?.type ?? '')
      ? new Set(
          rules.reportNullSources(
            result,
            reference.fields.map((id) => (id.includes('.') ? id : table.id + '.' + id)),
          ),
        )
      : undefined;
    const missingKeys = referenceSources.map((source, index) => {
      const field = sourceField(document, table, source)?.field;
      if (!field) fail('参照元の項目がありません: ' + source, source);
      return missingReferenceValue(field, referenceValues[index]);
    });
    // Report owners explicitly use their component's source-specific isNull(),
    // including BYTEA's non-byte placeholder; do not replace it with wire tests.
    const nullKey = reportNulls
      ? referenceSources.some((source) => reportNulls.has(source))
      : missingKeys.some(Boolean);
    const markMissingReference = () => {
      if (!fn) return;
      const sources = reference.fields.map((id) => (id.includes('.') ? id : table.id + '.' + id));
      const states = rules.states(result);
      const visible = sources.filter(
        (source) =>
          (fn.type === 'XF110' ? fn.columns : fn.fields).some(
            (item) => item.source === source && item.visible,
          ) && states[source.replace('.', '_')]?.editable !== false,
      );
      for (const source of visible.length ? visible : sources.slice(0, 1))
        rules.setFieldError(result, source, '参照先の' + target.name + 'が見つかりません。');
      onValidationStage?.(result);
    };
    // XF290:690 queries every nonnullable key, including the empty STRING literal.
    // Its only skip is the nullable/component-null guard, not the other owners' empty-key fallback.
    if (
      (nullableKey && nullKey && !(fn?.type === 'XF390' && rules.isReportDetailScope(result))) ||
      (!['XF290', 'XF390'].includes(fn?.type ?? '') && missingKeys.every(Boolean))
    ) {
      if (validateReferenceStages && !nullableKey && reference.attributes.Optional !== 'T')
        markMissingReference();
      continue;
    }
    let params: ReturnType<typeof boundValue>[];
    try {
      params = referenceValues.map((value, index) =>
        value === null ? null : boundValue(target, keys[index]!, value),
      );
    } catch (error) {
      // An invalid typed reference key is a cell validation error, not a VM
      // exception. XF110 must still visit later references and every other row.
      if (
        fn?.type !== 'XF110' ||
        event !== 'BU' ||
        !checkErrors ||
        !(error instanceof FieldValidationError)
      )
        throw error;
      for (const id of reference.fields)
        rules.setFieldError(result, id.includes('.') ? id : table.id + '.' + id, error.message);
      onValidationStage?.(result);
      continue;
    }
    const fetched = new Set(
      referenceFields
        .map((field) => field.id)
        .filter(
          (id) =>
            fn?.type !== 'XF390' ||
            rules.isReportReadSource(result, (reference.alias || reference.target) + '.' + id),
        ),
    );
    const readRules =
      (initialRecordReferences || event.split(',').includes('AR')) &&
      ['XF100', 'XF110', 'XF200', 'XF300', 'XF310'].includes(fn?.type ?? '')
        ? rules
        : undefined;
    const filter =
      predicate ?? view((db) => compileReferencePredicate(db, target, reference, document));
    const projected = rules.borrowedMainList
      ? reference.displayFields.filter((id) =>
          target.fields.some((field) => field.id === id && !field.virtual),
        )
      : [];
    const nativeColumns = projected.length ? projected : keys;
    const nativeSql =
      rules.borrowedMainList &&
      !filter.sql &&
      referenceDependencyFields(table, reference).every((id) => nativeColumns.includes(id))
        ? nativeListReferText(
            target,
            nativeColumns,
            keys,
            referenceSources.map((source) => sourceField(document, table, source)!.field),
            referenceValues,
            params,
          )
        : undefined;
    const read = () =>
      view((db) => {
        const projection = runtimeReadProjection(db, document, target, fetched);
        const from = referenceTable(db, document, target);
        const select = () => {
          const statement = db.prepare(
            'SELECT ' +
              (nativeSql === undefined ? projection : nativeColumns.map(quote).join(',')) +
              ' FROM ' +
              from +
              ' AS ' +
              quote(FIXED_WHERE_ALIAS) +
              ' WHERE ' +
              keys.map((id) => quote(id) + ' = ?').join(' AND ') +
              (filter.sql ? ' AND ' + filter.sql : ''),
          );
          statement.setReadBigInts(true);
          if (nativeSql !== undefined) {
            // A later authored next() must see the whole shared relation,
            // including non-unique refer keys, under the normal image budget.
            const image = new ListReadSnapshot();
            try {
              const fields = captureBorrowedListRows(image, db, statement, params);
              return image.state!.keys.map((tuple) =>
                Object.fromEntries(fields.map((field, index) => [field, tuple[index]!])),
              );
            } finally {
              image.clear();
            }
          }
          const first = statement.get(...params, ...filter.params);
          return first ? [first] : [];
        };
        if (reportRead) return reportStatementRead(select);
        return (
          generatedRelationRead(
            readRules,
            target,
            target.attributes.DB ? '' : physicalTable(db, document.id, target.id),
            select,
          ) ?? []
        );
      });
    const row = rules.borrowedMainList
      ? rules.listReferRow(
          // Keep Web-only bound queries distinct, including dynamic bindings after BR(alias).
          nativeSql === undefined
            ? JSON.stringify(
                [target.id, keys, [...fetched], filter.sql, params, filter.params],
                (_, value: unknown) =>
                  typeof value === 'bigint' ? { integer: String(value) } : value,
              )
            : '',
          nativeSql,
          target,
          read,
        )
      : read()[0];
    if (
      !row &&
      fn &&
      ['XF200', 'XF110', 'XF310'].includes(fn?.type ?? '') &&
      (checkErrors || validateReferenceStages) &&
      /^B[CDU]$/.test(event) &&
      !deferMissing &&
      reference.attributes.Optional !== 'T'
    )
      markMissingReference();
    // XF310:1368–1382 loads alias columns only on success, just like XF100/110.
    // A miss skips AR(alias) and preserves initialized or previously loaded cells,
    // including BR(alias) assignments; required BU/BC validation above still applies.
    // XF200 separately clears its reference cells before the lookup.
    if (row || !['XF100', 'XF110', 'XF200', 'XF290', 'XF310', 'XF390'].includes(fn?.type ?? ''))
      for (const field of referenceFields.filter(
        (field) =>
          !field.virtual &&
          fetched.has(field.id) &&
          (nativeSql === undefined || nativeColumns.includes(field.id)) &&
          (fn?.type !== 'XF390' ||
            Object.hasOwn(result, (reference.alias || reference.target) + '.' + field.id)),
      ))
        result[(reference.alias || reference.target) + '.' + field.id] = row
          ? ['XF290', 'XF390'].includes(fn?.type ?? '')
            ? fn?.type === 'XF390' && rules.isReportDetailScope(result)
              ? reportDetailReadValue(field, wire(row[field.id]))
              : reportReadValue(field, wire(row[field.id]))
            : wire(row[field.id], field.type === 'CHAR')
          : null;
    // A successful reference load restores physical-read origin/snapshots, even
    // after typed initialization. XF110_SubList and XF310 (:7722–7760) both use
    // setValueOfResultSet; a miss must not overwrite the existing old value.
    if (
      fn &&
      (event.split(',').includes('AR') ||
        (fn.type === 'XF110' && event === 'BU') ||
        (fn.type === 'XF310' && !!row)) &&
      (!retained || row)
    )
      rules.captureOld(
        result,
        referenceFields
          .filter((field) => !field.virtual && (fn.type !== 'XF390' || fetched.has(field.id)))
          .map((field) => (reference.alias || reference.target) + '.' + field.id),
        !!row,
      );
    if (fn && event.split(',').includes('AR') && row) {
      const physicalFields = referenceFields.filter(
        (field) => !field.virtual && (fn.type !== 'XF390' || fetched.has(field.id)),
      );
      // XF100:1054–1056 guards reference readers with hasValueOf(), unlike
      // primary reads and XF110/XF300 references. Native SELECT excludes virtual
      // fields, falling back to target keys when none remain (6027–6046).
      // XFTableOperator:1101–1114 resolves PhysicalID before testing membership.
      // NULL values still count; extra DB/definition columns outside Fields do not.
      const declaredFields = new Set(reference.displayFields);
      const projectedFields = physicalFields.filter((field) => declaredFields.has(field.id));
      const selectedFields = new Set(
        projectedFields.length ? projectedFields.map((field) => field.id) : keys,
      );
      const colorFields = referenceFields.filter(
        (field) =>
          (fn.type !== 'XF100' || selectedFields.has(field.attributes.PhysicalID || field.id)) &&
          (fn.type !== 'XF390' || fetched.has(field.id)),
      );
      rules.markColumnRead(
        result,
        physicalFields.map((field) => (reference.alias || reference.target) + '.' + field.id),
        colorFields.map((field) => (reference.alias || reference.target) + '.' + field.id),
      );
    }
    if (row) {
      yield* run('AR(' + (reference.alias || reference.target) + ')');
      // The original still dispatches terminal AR() after a reference-stage rejection,
      // but never reads any later reference for that row.
      if (selectedAt && !selectedAt(result, reference.alias || reference.target)) {
        rejectedAfterReference = true;
        break;
      }
    }
  }
  yield* run('AR()');
  // Existing Web definitions may attach terminal AR/empty and before-write/empty
  // rules. Dispatch only the exact phase; native reference phases must not replay.
  if (terminalEmpty) yield* run('');
  if (fn && event.split(',').includes('AR') && !(fn.type === 'XF110' && rules.inBatchEditing))
    rules.setupByteaTypes(result);
  if (fn && checkErrors && fn.type !== 'XF110') rules.assertValid(result, table);
  // Terminal rules still run for a rejected reference row, but their assignments
  // must never revive it (the following references were intentionally skipped).
  if (rejectedAfterReference) throw SKIP_READ_ROW;
  return result;
}
export function applicationList(
  db: DatabaseSync,
  functionId: string,
  query: RuntimeQuery,
  retainedRules?: RuleExecution,
  fullList = false,
): AppPage {
  const { document, fn } = context(db, functionId);
  const read = (rules: RuleExecution) =>
    runRuleSteps(rules, applicationListSteps(db, functionId, query, rules, fullList));
  return retainedRules ? read(retainedRules) : withRules(db, document, fn, read);
}

/** XF110_SubList:1247–1299 re-reads only checked rows, then initializes BU read phases.
 * REFLECT belongs to the main-list selection (XF110:1378–1400,3334–3374), not
 * this edit reread: never seed values from offers or reapply selection filters.
 * No write/check lifecycle is performed here; see applicationValidateBatchRows. */
export function applicationBatchRows(
  db: DatabaseSync,
  functionId: string,
  offers: AppRecord[],
  rules: RuleExecution,
  retainedRows: AppRecord[] = [],
  ending?: SyncReadEnding,
): Promise<AppRecord[]> {
  return runRuleStepsAsync(
    rules,
    batchReadSteps(db, functionId, offers, rules, retainedRows, ending),
  );
}

function* batchReadSteps(
  db: DatabaseSync,
  functionId: string,
  offers: readonly Pick<AppRecord, 'key' | 'revision'>[],
  rules: RuleExecution,
  retainedRows: AppRecord[],
  ending?: SyncReadEnding,
): RuleSteps<AppRecord[]> {
  const { document, table, fn } = rules.listReadView(db, (view) => context(view, functionId));
  if (fn.type !== 'XF110') fail('一括編集の機能を指定してください。');
  // This transition runs BU read phases; reject remote write targets before any rule.
  assertMainWrite(db, document.id, table, 'XF110');
  assertBatchDetailPhases(table, fn, 'AR,BU');
  const rows: AppRecord[] = [];
  for (const offer of offers) {
    let item: AppRecord;
    try {
      item = rules.listReadView(db, (view) =>
        record(
          view,
          document,
          table,
          rawRecord(view, document, table, offer.key, fn, undefined, ending ? rules : undefined),
        ),
      );
    } catch (error) {
      if (!ending || !(error instanceof RecordReadMiss)) throw error;
      ending.missing(error.message);
      continue;
    }
    if (item.revision !== offer.revision)
      throw new StorageError('対象レコードが変更されました。再検索してください。', 409);
    const scope: RecordValues = Object.fromEntries(
      table.fields.map((field) => [table.id + '.' + field.id, item.values[field.id] ?? null]),
    );
    for (const reference of table.references) {
      for (const field of referenceScopeFields(db, document, table, reference))
        scope[(reference.alias || reference.target) + '.' + field.id] = null;
    }
    const retained = retainedRows.find((row) =>
      primaryKey(table).every((field) => row.key[field] === item.key[field]),
    );
    if (retained) rules.transferScope(retained.values, scope);
    // SubList:1276–1280: BU BR(), the entire AR reference fetch, then BU AR().
    // Initialize once: AR must preserve assignments and field state made by BU BR().
    rules.initializeBatchRead(table, item.values, scope);
    const prepared = yield [
      table,
      fn,
      item.values,
      'BU',
      'BR()',
      undefined,
      scope,
      undefined,
      false,
    ];
    try {
      yield* referenceSteps(
        db,
        rules,
        document,
        table,
        prepared,
        fn,
        {},
        'AR',
        undefined,
        undefined,
        scope,
        undefined,
        true,
        false,
        undefined,
        [],
        false,
      );
    } catch (error) {
      // This local SubList reference catch returns to the in-flight row.
      if (!ending || !isOrdinaryScriptFault(error)) throw error;
      ending.onFault(error);
    }
    const current = Object.fromEntries(
      table.fields.map((field) => [field.id, scope[table.id + '.' + field.id] ?? null]),
    );
    yield [table, fn, current, 'BU', 'AR()', undefined, scope, undefined, false];
    rules.setupByteaTypes(scope);
    if (!ending?.isClosed())
      rows.push({ ...item, values: scope, fieldStates: offeredStates(rules, scope) });
  }
  return rows;
}

function assertBatchDetailPhases(table: ModelTable, fn: ModelFunction, events: string) {
  const unsupported = unsupportedRulePhase([...table.scripts, ...fn.scripts], events, [
    '',
    ...ruleReferencePhases(table),
  ]);
  if (unsupported !== undefined) fail('このイベントの実行段階は未対応です: ' + unsupported);
}

/** R10/R11 additive interface: validation prepares the entire authoritative detail set;
 * persistence is a separate per-row hook so R11 can insert groups before each detail
 * and run its post-group events before the common invocation commits. No transaction
 * or VM is created here: the caller owns boundaries, CHECK preview and commit policy. */
export async function applicationValidateBatchRows(
  db: DatabaseSync,
  functionId: string,
  rows: AppRecord[],
  rules: RuleExecution,
  deferredSources: string[] = [],
  onLateRuleError?: (error: RuleScriptError) => void,
): Promise<{ prepared: PreparedWrite[]; errors: string[] }> {
  const ctx = context(db, functionId);
  const { document, table, fn } = ctx;
  if (fn.type !== 'XF110') fail('一括編集の機能を指定してください。');
  assertMainWrite(db, document.id, table, 'XF110');
  assertBatchDetailPhases(table, fn, 'BU');
  const assertRows = () =>
    rows.map((row) => {
      const before = record(db, document, table, rawRecord(db, document, table, row.key, fn));
      if (before.revision !== row.revision)
        throw new StorageError(
          '編集対象が変更されました。検索条件に戻り、再検索してください。',
          409,
        );
      return before;
    });
  const before = assertRows(); // Check even untouched targets, before running any BU.
  const prepared: PreparedWrite[] = [];
  const errors: string[] = [];
  for (const [index, row] of rows.entries()) {
    const scope = row.values; // Stable scope preserves primary old values and field identities.
    rules.clearErrors(scope);
    rules.resetEditable(scope);
    for (const reference of table.references) {
      for (const field of referenceScopeFields(db, document, table, reference))
        scope[(reference.alias || reference.target) + '.' + field.id] = null;
    }
    // SubList:1112–1153 / DetailTable.runScript:7639–7666 accumulates each
    // stage's errors. A later setError(false) must not approve this attempt.
    const stageFailures = new Map<string, string>();
    const retainFailures = (scope: RecordValues) => {
      for (const [source, state] of Object.entries(offeredStates(rules, scope)))
        if (state.invalid && !stageFailures.has(source))
          stageFailures.set(source, state.error || state.warning || '入力を確認してください。');
    };
    const values = localValues(table, scope);
    try {
      await runRuleStepsAsync(
        rules,
        referenceSteps(
          db,
          rules,
          document,
          table,
          values,
          fn,
          {},
          'BU',
          before[index]!.values,
          undefined,
          scope,
          undefined,
          true,
          true,
          undefined,
          [],
          true,
          retainFailures,
          deferredSources,
        ),
      );
    } catch (error) {
      if (!onLateRuleError || !isOrdinaryScriptFault(error)) throw error;
      onLateRuleError(error);
      rules.collectAfterScriptError(table, values, scope);
      retainFailures(scope);
    }
    // Restore transient failures for actionable redisplay. The next CHECK/UPDATE
    // clears them and starts a new accumulator, preserving correction/retry.
    for (const [source, message] of stageFailures) rules.setFieldError(scope, source, message);
    const current = localValues(table, scope);
    const report = (error: FieldValidationError, sources: string[]) => {
      const message = error.message;
      for (const source of sources) rules.setFieldError(scope, source, message);
      errors.push(`${index + 1}行: ${message}`);
    };
    // SubList:5781–5786 counts component constraints only on visible,
    // editable primary columns (including virtual ones), not reference fields.
    const editable = rules.batchValidationEditable(scope);
    for (const item of fn.columns) {
      const resolved = sourceField(document, table, item.source);
      if (
        !resolved ||
        resolved.reference ||
        !item.visible ||
        optionTokens(item.options).includes('HIDDEN') ||
        editable[item.source.replace('.', '_')] === false ||
        deferredSources.includes(item.source)
      )
        continue;
      try {
        validateBatchFieldConstraints(resolved.field, item, current[resolved.field.id] ?? null);
        if (resolved.field.virtual)
          validateScreenFieldValue(resolved.field, current[resolved.field.id] ?? null);
      } catch (error) {
        if (!(error instanceof FieldValidationError)) throw error;
        report(error, [item.source]);
      }
    }
    for (const field of table.fields.filter((field) => !field.virtual)) {
      const source = table.id + '.' + field.id;
      if (deferredSources.includes(source)) continue;
      try {
        current[field.id] = normalizeNativeFieldValue(
          field,
          current[field.id] ?? null,
          primaryKey(table).includes(field.id),
        );
        const state = rules.states(scope)[source.replace('.', '_')];
        if (
          state?.valueList?.length &&
          current[field.id] != null &&
          !(field.nullable && current[field.id] === '') &&
          !state.valueList.some((value) => normalizeFieldValue(field, value) === current[field.id])
        )
          throw new FieldValidationError(
            field.name + ': 定義された候補から選択してください。',
            field.id,
          );
        validateFieldChoices(
          db,
          document,
          table,
          { [field.id]: current[field.id]! },
          table.fields.filter((item) => item.id !== field.id).map((item) => item.id),
        );
      } catch (error) {
        if (!(error instanceof FieldValidationError)) throw error;
        report(error, [source]);
      }
    }
    const entry: PreparedWrite = {
      table,
      fn,
      operation: 'update',
      values: current,
      before: before[index]!,
      event: 'U',
      scope,
      scopeWrites: {},
    };
    try {
      if (['T', 'true'].includes(table.attributes.NoUpdate ?? ''))
        fail('このテーブルは更新禁止です。');
      assertWriteKeys(entry, {}, (message) => {
        throw new FieldValidationError(message);
      });
      if (!Object.values(offeredStates(rules, scope)).some((state) => state.invalid))
        validateUniqueKeys(
          db,
          document,
          table,
          current,
          before[index]!.values,
          deferredSources.map((source) => source.slice(table.id.length + 1)),
        );
    } catch (error) {
      if (!(error instanceof FieldValidationError)) throw error;
      const field = error.field;
      report(
        error,
        field ? [table.id + '.' + field] : primaryKey(table).map((id) => table.id + '.' + id),
      );
    }
    row.fieldStates = offeredStates(rules, scope);
    for (const [source, state] of Object.entries(row.fieldStates))
      if (state.invalid && !errors.includes(`${index + 1}行: ${state.error}`))
        errors.push(
          `${index + 1}行: ${source}: ${state.error || state.warning || '入力を確認してください。'}`,
        );
    prepared.push(entry);
  }
  // BU/AR() may change keys after reference reads. Validate the entire final
  // reference graph (including other edited rows) through the shared adapter;
  // do not replay BU or write temporary business rows during CHECK.
  const projectedRows = prepared.map((entry) => entry.values);
  for (const [index, entry] of prepared.entries()) {
    const row = rows[index]!;
    if (Object.values(row.fieldStates ?? {}).some((state) => state.invalid)) continue;
    for (const reference of table.references) {
      if (
        reference.fields.some((id) =>
          deferredSources.includes(id.includes('.') ? id : table.id + '.' + id),
        )
      )
        continue;
      try {
        validateReferences(
          db,
          document,
          table,
          { ...entry.scope, ...entry.values },
          projectedRows,
          [reference],
        );
      } catch (error) {
        if (!(error instanceof FieldValidationError)) throw error;
        const message = error.message;
        for (const id of reference.fields)
          rules.setFieldError(row.values, id.includes('.') ? id : table.id + '.' + id, message);
        errors.push(`${index + 1}行: ${message}`);
      }
    }
    row.fieldStates = offeredStates(rules, row.values);
  }
  // Detect collisions between edited targets, not just against their stored values.
  for (const key of table.keys.filter((key) => key.type === 'SK')) {
    const seen = new Map<string, number>();
    for (const [index, entry] of prepared.entries()) {
      if (
        key.fields.some(
          (id) => entry.values[id] == null || deferredSources.includes(table.id + '.' + id),
        )
      )
        continue;
      const token = JSON.stringify(
        key.fields.map((id) => comparableSqlValue(boundNativeValue(table, id, entry.values[id]!))),
      );
      const previous = seen.get(token);
      if (previous !== undefined) {
        for (const i of [previous, index]) {
          for (const id of key.fields)
            rules.setFieldError(
              rows[i]!.values,
              table.id + '.' + id,
              '選択した行のキーが重複しています。',
            );
          rows[i]!.fieldStates = offeredStates(rules, rows[i]!.values);
          errors.push(`${i + 1}行: 選択した行のキーが重複しています。`);
        }
      } else seen.set(token, index);
    }
  }
  assertRows(); // BU/child operators may have changed any selected row.
  return { prepared, errors: [...new Set(errors)] };
}

/** Same grouped SQL/AU/AC adapter as the public SubList. A native group
 * dispatch exception stops only the successor loop; no child Map is adopted. */
export function applicationUpdateBorrowedBatch(
  db: DatabaseSync,
  document: ModelDocument,
  rules: RuleExecution,
  grouping: import('./application-batch-grouping').BatchGrouping,
  rows: AppRecord[],
  prepared: PreparedWrite[],
  successor: (id: string, parameters: ScriptParameters) => Promise<boolean>,
  reserveNumbers?: () => RecordValues,
) {
  const entries = new Map(prepared.map((entry) => [batchWriteKey(entry.before!.key), entry]));
  let running = true;
  return grouping.update(
    rules,
    rows,
    async (row, _links, projected) => {
      const entry = entries.get(batchWriteKey(row.key));
      if (!entry) throw terminalHostError(new Error('Missing prepared SubList row.'));
      await applicationPersistBatchRow(db, rules, document, entry, row, projected);
    },
    async (id, parameters) => {
      if (running) running = await successor(id, parameters);
      return { returnMap: {} }; // BatchGrouping does not consume the result.
    },
    reserveNumbers,
  );
}
const batchWriteKey = (key: RecordValues) =>
  JSON.stringify(Object.entries(key).sort(([a], [b]) => a.localeCompare(b)));

export async function applicationPersistBatchRow(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  prepared: PreparedWrite,
  row?: AppRecord,
  projectedRows: RecordValues[] = [],
): Promise<AppRecord | null> {
  assertMainWrite(db, document.id, prepared.table, 'XF110');
  if (row) {
    prepared.scope = row.values;
    prepared.values = normalized(prepared.table, localValues(prepared.table, row.values));
    assertWriteKeys(prepared);
    validateFieldChoices(db, document, prepared.table, prepared.values);
    validateReferences(
      db,
      document,
      prepared.table,
      { ...prepared.scope, ...prepared.values },
      projectedRows,
    );
    validateUniqueKeys(db, document, prepared.table, prepared.values, prepared.before?.values);
  }
  return runRuleStepsAsync(
    rules,
    persistWriteSteps(db, rules, document, prepared),
    (error, step) => {
      if (step[3] === 'AU' && isOrdinaryScriptFault(error)) throw new BatchAfterWriteError(error);
    },
  );
}

/** A real SubList AU/AC script exception returns a live 99 after rollback. */
export class BatchAfterWriteError extends Error {
  constructor(cause: RuleScriptError) {
    super(cause.message, { cause });
  }
}

/** Key/record choice is not a function invocation: do not run its BR/AR scripts here. */
export function applicationPicker(
  db: DatabaseSync,
  functionId: string,
  query: RuntimeQuery,
): AppPage {
  const { document, fn } = context(db, functionId);
  if (!['XF200', 'XF300', 'XF310'].includes(fn.type))
    fail('単票・見出しの選択機能を指定してください。');
  return withRules(db, document, fn, (rules) =>
    runRuleSteps(rules, applicationListSteps(db, functionId, query, rules, false, true)),
  );
}

export function applicationListAsync(
  db: DatabaseSync,
  functionId: string,
  query: RuntimeQuery,
  rules: RuleExecution,
  fullList = false,
): Promise<AppPage> {
  return runRuleStepsAsync(rules, applicationListSteps(db, functionId, query, rules, fullList));
}

export type BorrowedListCursor = {
  image: ListReadSnapshot;
  fields?: string[];
  /** The HTTP D13 reader freezes key membership/order, not payload. */
  liveKeys?: true;
};

function captureBorrowedListRows(
  image: ListReadSnapshot,
  db: DatabaseSync,
  statement: StatementSync,
  params: SQLInputValue[],
) {
  try {
    return image.captureRows(db, statement, params);
  } catch (error) {
    // At this boundary inputs are already compiled. Retention refusal or an
    // invalid image is a host read failure, never an editable search error.
    throw terminalHostError(error);
  }
}

type ListReaderQuery = RuntimeQuery & { borrowedCursor?: BorrowedListCursor };

/** 6a private adapter. The same list phases run, but SQL is scoped to each
 * synchronous use-right and can resume on a replacement connection. */
export function applicationBorrowedListAsync(
  functionId: string,
  query: Omit<RuntimeQuery, 'readSnapshot'>,
  rules: RuleExecution,
  borrowedCursor: BorrowedListCursor,
): Promise<AppPage> {
  return runRuleStepsAsync(
    rules,
    applicationListSteps(undefined, functionId, { ...query, borrowedCursor }, rules, true),
  );
}

function* applicationListSteps(
  db: DatabaseSync | undefined,
  functionId: string,
  query: ListReaderQuery,
  rules: RuleExecution,
  fullList: boolean,
  picker = false,
): RuleSteps<AppPage> {
  const { document, fn, table } = rules.listReadView(db, (view) => context(view, functionId));
  const count = ['XF100', 'XF110'].includes(fn.type) ? listingReadCount(fn) : 0;
  if (rules.borrowedMainList && (!['XF100', 'XF110'].includes(fn.type) || picker))
    throw terminalHostError(new Error('Invalid borrowed main list reader.'));
  const page = yield* listRecordSteps(
    db,
    rules,
    document,
    table,
    fn,
    query,
    undefined,
    undefined,
    picker || ['XF300', 'XF310'].includes(fn.type),
    ['XF100', 'XF110'].includes(fn.type) ? count || -1 : 50,
    fullList,
  );
  // Only a successful explicit search saves preferences; initial listing/pagination do not.
  if (
    ['XF100', 'XF110'].includes(fn.type) &&
    query.refresh &&
    (query.remember === true || query.remember === 'true') &&
    !query.more &&
    !(query.offset ?? 0)
  ) {
    const values = { ...page.filterDefaults, ...JSON.parse(query.filters ?? '{}') };
    rules.listReadView(db, (view) => saveFilterValues(view, document, table, fn, values));
  }
  return page;
}

/** Sort all retained evaluated rows once, after each native read block, without running read rules. */
export function orderApplicationRows(
  db: DatabaseSync,
  functionId: string,
  query: RuntimeQuery,
  records: AppRecord[],
  preservePhysicalOrder = false,
): AppRecord[] {
  const { document, fn, table } = context(db, functionId);
  const compiled = compileQuery(db, document, table, fn, query);
  if (preservePhysicalOrder && !compiled.evaluated) return records;
  const ordering = compiled.retainedOrder;
  return selectEvaluated(records, ordering, 0, -1).records;
}
function listingReadCount(fn: ModelFunction) {
  const raw = fn.attributes.InitialReadCount ?? '';
  if (raw === '') return 0;
  if (!/^(0|[1-9]\d*)$/.test(raw) || !Number.isSafeInteger(Number(raw)))
    fail('InitialReadCountは0以上の整数で指定してください。');
  // Explicit positive values are native source-row block sizes; zero reads all rows.
  return Number(raw);
}
function offeredStates(rules: RuleExecution, scope: RecordValues): Record<string, AppFieldState> {
  const states = rules.states(scope);
  return Object.fromEntries(
    Object.keys(scope).flatMap((source) => {
      const state = states[source.replace('.', '_')];
      return state
        ? [
            [
              source,
              {
                color: state.color,
                enabled: state.enabled,
                editable: state.editable,
                error: state.error,
                warning: state.warning,
                invalid: state.invalid,
                valueList: state.valueList,
              },
            ],
          ]
        : [];
    }),
  );
}
function listRecords(...args: Parameters<typeof listRecordSteps>): AppPage {
  return runRuleSteps(args[1], listRecordSteps(...args));
}
function* listRecordSteps(
  db: DatabaseSync | undefined,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  query: ListReaderQuery,
  condition?: { sql: string; params: SQLInputValue[] },
  ambient?: RecordValues,
  preview = false,
  limit = 50,
  fullList = false,
  readEvents = 'AR',
  readCompleted?: (lastRow?: AppRecord, liveScope?: RecordValues) => void,
  aggregateCandidate = false,
  nativeHeaderRead?: {
    primaryAccepted: () => void;
    scope: RecordValues;
    image?: BorrowedListCursor;
    freeze?: boolean;
  },
  nativeAggregateRead?: { scope: RecordValues; onReferenceFault: (error: RuleScriptError) => void },
): RuleSteps<AppPage> {
  const view = <T>(read: (db: DatabaseSync) => T) => rules.listReadView(db, read);
  const borrowed = rules.borrowedMainList;
  if (borrowed !== !!query.borrowedCursor || (query.borrowedCursor && query.readSnapshot))
    throw terminalHostError(new Error('Mixed or missing list cursor binding.'));
  const cursor = query.borrowedCursor ?? nativeHeaderRead?.image;
  const frozen = borrowed || rules.ownedSyncRead || nativeHeaderRead?.freeze;
  if (
    !preview &&
    !((query.pagedRead || borrowed) && query.more === true) &&
    ['XF100', 'XF110'].includes(fn.type) &&
    [...table.scripts, ...fn.scripts].some(
      (script) => hasRuleEvent(script, 'BR') && script.attributes.ReadScope === 'QUERY',
    )
  ) {
    const queryScope = { ...ambient };
    yield [table, fn, {}, 'BR', '', undefined, queryScope, undefined, true, 'QUERY'];
    rules.releaseListReadScope(queryScope, false);
  }
  const {
    from: physical,
    where,
    params,
    ordering,
    filterDefaults,
    reflections,
    selectionAt,
    filterPromptLists,
    evaluated,
  } = view((db) => compileQuery(db, document, table, fn, query, condition, !!nativeHeaderRead));
  const pagedRead = query.pagedRead === true && !preview;
  const snapshot = pagedRead ? (cursor?.image ?? query.readSnapshot) : undefined;
  if (pagedRead && !snapshot) fail('一覧の保持状態がありません。再検索してください。');
  const keyFields = primaryKey(table);
  const prepareBlock = (db: DatabaseSync) => {
    const statement = db.prepare(
      'SELECT ' +
        runtimeReadProjection(db, document, table) +
        ' FROM ' +
        physical +
        where +
        ' ORDER BY ' +
        ordering +
        ' LIMIT ? OFFSET ?',
    );
    statement.setReadBigInts(true);
    return statement;
  };
  const readRules =
    !preview &&
    !aggregateCandidate &&
    (['XF100', 'XF110'].includes(fn.type) || (condition && ['XF300', 'XF310'].includes(fn.type)))
      ? rules
      : undefined;
  const total = view((db) =>
    generatedRelationRead(
      readRules,
      table,
      readRules && !table.attributes.DB ? physicalTable(db, document.id, table.id) : '',
      () => {
        if (snapshot && !query.more) {
          if (cursor && !cursor.liveKeys) {
            // Native next() iterates a Relation, including values from the old epoch
            // when an in-flight BR/AR rewinds. Keep the bounded full image.
            cursor.fields = captureBorrowedListRows(snapshot, db, prepareBlock(db), [
              ...params,
              -1,
              0,
            ]);
          } else {
            // Public D13 freezes membership/order, not the row payloads.
            snapshot.capture(db, physical, where, params, ordering, keyFields);
          }
        }
        return (
          snapshot?.state?.keys.length ??
          Number(db.prepare('SELECT COUNT(*) AS n FROM ' + physical + where).get(...params)!.n)
        );
      },
    ),
  );
  if (total === undefined) {
    readCompleted?.();
    return {
      records: [],
      total: 0,
      offset: query.offset ?? 0,
      limit: pagedRead ? DEFAULT_LIST_PAGE_SIZE : limit,
      filterDefaults,
      filterPromptLists,
      fieldChoices: view((db) => screenChoices(db, document, table, fn)),
      readCount: 0,
      hasMore: false,
      ...(pagedRead ? { pagedRead: true, loadedCount: 0, missingCount: 0 } : {}),
    };
  }
  const source = snapshot?.state;
  if (snapshot && (!source || Number(query.offset ?? 0) !== source.position))
    throw new StorageError('続きの読取位置が変わりました。再検索してください。', 409);
  const startPosition = source?.position ?? 0;
  if (!nativeHeaderRead && !['XF100', 'XF110'].includes(fn.type) && limit === 1000 && total > limit)
    fail('一括編集は1000行までです。明細を省略せず、処理を中止しました。');
  if (pagedRead) limit = DEFAULT_LIST_PAGE_SIZE;
  const block = pagedRead || (['XF100', 'XF110'].includes(fn.type) && listingReadCount(fn) > 0);
  const pageComplete = () =>
    pagedRead &&
    query.readAll !== true &&
    query.readAll !== 'true' &&
    records.length >= DEFAULT_LIST_PAGE_SIZE;
  // Read-only offers keep detached row-keyed host state, not heavy guest indexes.
  // XF310 grid rows and the live XF300 tab retain CHECK/summary/reload bindings.
  // Add-row candidates are reread into new BC/edit scopes, never edited in place.
  const transientReadScope =
    !nativeHeaderRead &&
    (['XF100', 'XF110', 'XF200', 'XF300'].includes(fn.type) || aggregateCandidate);
  if (evaluated && !nativeHeaderRead && !['XF100', 'XF110'].includes(fn.type) && total > 1000)
    fail(
      '計算・参照項目の検索は候補1000行までです。物理項目の条件で絞り込んでください。結果を省略せず、処理を中止しました。',
    );
  if (evaluated && preview && evaluated.columns.some((column) => column.field.virtual))
    fail('見出し選択での仮想項目の検索は未対応です。');
  const statement = db && !frozen ? prepareBlock(db) : undefined;
  // Only the legacy read can retain a StatementSync. Owner reads fetch the
  // current token using their active view, even after an in-row rewind.
  const tokenStatement = (frozen ? undefined : db)?.prepare(
    'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
  );
  const records: AppRecord[] = [];
  const lateVirtualCandidates =
    evaluated?.columns.some((column) => column.field.virtual) &&
    [...table.scripts, ...fn.scripts].some(
      (script) => (script.phase === 'AR()' || script.phase === '') && hasRuleEvent(script, 'AR'),
    )
      ? evaluated.columns.filter((column) => column.field.virtual).map((column) => column.source)
      : [];
  const plainRead =
    !preview &&
    !ambient &&
    !nativeHeaderRead &&
    !aggregateCandidate &&
    readEvents === 'AR' &&
    !evaluated &&
    !Object.keys(reflections).length
      ? rules.plainListReadPlan(table, fn)
      : undefined;
  const selectionKeys = functionKeyFields(fn, table);
  let plainTailInput: RecordValues | undefined;
  const deadline = Date.now() + 10_000;
  const imageRow = (fields: string[], values: SQLOutputValue[]) =>
    Object.fromEntries(fields.map((field, index) => [field, values[index]!]));
  // A bounded XF100 block counts primary-source rows, including those rejected after AR.
  // Without read blocks, retain the existing evaluated-query 1000-candidate contract.
  function* snapshotRows() {
    if (!source) return;
    const scanStarted = listReadScanClock.now();
    // Public D13 reloads by key without reapplying mutable WHERE/order expressions.
    const prepareKey = (view: DatabaseSync) => {
      const statement = view.prepare(
        'SELECT ' +
          runtimeReadProjection(view, document, table) +
          ' FROM ' +
          physical +
          ' WHERE ' +
          keyFields.map((id) => quote(id) + ' IS ?').join(' AND '),
      );
      statement.setReadBigInts(true);
      return statement;
    };
    const row = !cursor && db ? prepareKey(db) : undefined;
    // Check before advancing: rejected rows and missing keys consume scan slots
    // too, and no speculative next() may steal a key from the following window.
    const readAll = query.readAll === true || query.readAll === 'true';
    while (
      source.position < source.keys.length &&
      (readAll ||
        (source.position - startPosition < LIST_READ_SCAN_LIMIT &&
          // Always make progress. Time includes the complete BR/AR work yielded
          // below, but must never interrupt a row or consume the following key.
          (source.position === startPosition ||
            listReadScanClock.now() - scanStarted < LIST_READ_SCAN_BUDGET_MS)))
    ) {
      const tuple = source.keys[source.position++]!;
      const found = cursor?.liveKeys
        ? view((admitted) => prepareKey(admitted).get(...tuple))
        : row
          ? row.get(...tuple)
          : imageRow(cursor!.fields!, tuple);
      if (found) yield found;
      else source.missing++;
    }
  }
  const blockParams = [
    ...params,
    pagedRead
      ? -1
      : evaluated && !nativeHeaderRead && !['XF100', 'XF110'].includes(fn.type)
        ? 1000
        : limit,
    (evaluated && !nativeHeaderRead && !['XF100', 'XF110'].includes(fn.type)) ||
    (['XF100', 'XF110'].includes(fn.type) && !block)
      ? 0
      : (query.offset ?? 0),
  ];
  function* borrowedBlock() {
    const image = new ListReadSnapshot();
    try {
      // Quiesce before the first BR/AR; no cursor survives the guest turn.
      const fields = view((db) =>
        captureBorrowedListRows(image, db, prepareBlock(db), blockParams),
      );
      for (const values of image.state!.keys) yield imageRow(fields, values);
    } finally {
      image.clear();
    }
  }
  const sourceRows = source
    ? snapshotRows()
    : frozen
      ? borrowedBlock()
      : listReadRows(db!, statement!, blockParams, !!readRules && fn.type === 'XF310');
  let readCount = 0;
  let lastReadRecord: AppRecord | undefined;
  let lastLiveScope: RecordValues | undefined;
  // Each rule has its own CPU/API budget. Human input waits must not consume a wall-clock query budget.
  for (const row of sourceRows) {
    readCount++;
    if (
      evaluated &&
      !['XF100', 'XF110'].includes(fn.type) &&
      !rules.interactive &&
      Date.now() > deadline
    )
      fail('計算項目の検索が10秒を超えました。条件を絞り込んでください。処理を中止しました。');
    const item = view((db) => record(db, document, table, row, tokenStatement));
    if (plainRead) {
      plainTailInput = item.values;
      lastReadRecord = {
        ...item,
        ...plainRead(item.values),
        selectionKeys: Object.fromEntries(
          selectionKeys.map((key) => [
            key,
            // eslint-disable-next-line no-control-regex -- Original TableOperator uses Java String.trim().
            item.values[key]?.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '') ?? '',
          ]),
        ),
      };
      records.push(lastReadRecord);
      if (pageComplete()) break;
      continue;
    }
    // Native lists dispatch BR once per source row, never for a zero-row query.
    const empty = Object.fromEntries(table.fields.map((field) => [field.id, null]));
    // BR sees initialized fields, never the row fetched by the SQL cursor.
    const readScope: RecordValues = nativeAggregateRead
      ? { ...nativeAggregateRead.scope }
      : (nativeHeaderRead?.scope ?? {});
    for (const key of Object.keys(readScope)) delete readScope[key];
    Object.assign(readScope, ambient);
    if (aggregateCandidate) rules.setAggregateCandidateScope(readScope);
    rules.retainReadScope(table, item.values, readScope);
    for (const reference of table.references) {
      for (const field of view((db) => referenceScopeFields(db, document, table, reference)))
        readScope[(reference.alias || reference.target) + '.' + field.id] = null;
    }
    if (nativeHeaderRead) rules.initializeHeaderReadColumns(table, readScope);
    if (nativeAggregateRead) rules.initializeNextAggregateDetailRead(readScope);
    const prepared = preview
      ? item.values
      : yield [
          table,
          fn,
          empty,
          'BR',
          '',
          undefined,
          readScope,
          undefined,
          !(fn.type === 'XF310' && readEvents === 'AR,BU'),
          'ROW',
        ];
    for (const field of table.fields.filter((field) => field.virtual))
      item.values[field.id] = prepared[field.id] ?? null;
    const selectRow = (scope: RecordValues, aliases?: string[], lateVirtuals: string[] = []) =>
      selectEvaluatedSteps(
        item,
        selectionAt(aliases, lateVirtuals),
        scope,
        (values, reflection) => {
          if (preview) Object.assign(values, reflection);
          else rules.applyFilterReflection(values, reflection);
        },
      );
    let values: RecordValues;
    let seededOnFault: RecordValues | undefined;
    if (nativeHeaderRead && !evaluated?.where && !Object.keys(reflections).length)
      nativeHeaderRead.primaryAccepted();
    try {
      values = preview
        ? yield* referenceSteps(db, rules, document, table, item.values)
        : yield* readValueSteps(
            db,
            rules,
            document,
            table,
            fn,
            item.values,
            ambient,
            readScope,
            readEvents,
            evaluated?.where || Object.keys(reflections).length
              ? (scope, alias) => {
                  // XF100/XF300/XF110 main-list selection applies REFLECT after AR BR(),
                  // after each reference AR(alias), and again after terminal AR().
                  // Selection-scope only: XF110 edit rereads do not call this hook.
                  const available = [
                    table.id,
                    ...table.references
                      .slice(
                        0,
                        alias
                          ? table.references.findIndex(
                              (ref) => (ref.alias || ref.target) === alias,
                            ) + 1
                          : 0,
                      )
                      .map((ref) => ref.alias || ref.target),
                  ];
                  // A virtual not yet assigned may be calculated at terminal AR().
                  // Once BR() or AR(alias) assigned it, native selection can test it now.
                  const assigned = lateVirtualCandidates.length ? rules.assignedSources(scope) : [];
                  const lateVirtuals = lateVirtualCandidates.filter(
                    (source) => !assigned.includes(source.replace('.', '_')),
                  );
                  const selected = selectRow(scope, available, lateVirtuals);
                  if (!alias && selected) nativeHeaderRead?.primaryAccepted();
                  return selected;
                }
              : undefined,
          );
    } catch (error) {
      if (error === SKIP_READ_ROW) {
        if (transientReadScope) rules.releaseListReadScope(readScope, false);
        continue;
      }
      if (!nativeAggregateRead || !isOrdinaryScriptFault(error)) throw error;
      // XF310.java:1399–1405,1519–1534: the failed phase doesn't copy its
      // columns to the row Map. Keep the last seeded values there, and retain
      // the actual live cells separately for summary (including partial edits).
      nativeAggregateRead.onReferenceFault(error);
      seededOnFault = { ...readScope };
      rules.collectAfterScriptError(table, {}, readScope);
      rules.setupByteaTypes(readScope);
      values = readScope;
    }

    // Final selection follows terminal AR(), and synchronizes guest setters too.
    const selected = selectRow(values);
    if (!preview && fn.type === 'XF100') rules.captureNativeColumnObjects(readScope);
    const displayValues = preview ? {} : rules.binaryDisplayValues(readScope);
    const readRecord: AppRecord = {
      ...item,
      // Native XF300 and the private XF310 load reuse the live column objects.
      // The next BR must never clear or overwrite an earlier row's stored values.
      values: seededOnFault ?? (nativeHeaderRead ? { ...values } : values),
      ...(Object.keys(displayValues).length ? { displayValues } : {}),
      ...(!preview ? { fieldStates: offeredStates(rules, readScope) } : {}),
      ...(!preview && ['XF100', 'XF110'].includes(fn.type)
        ? {
            replyValues: rules.columnReplyValues(values),
            replyReadNulls: rules.columnReadNulls(values),
            selectionKeys: Object.fromEntries(
              functionKeyFields(fn, table).map((key) => [
                key,
                // eslint-disable-next-line no-control-regex -- Original TableOperator uses Java String.trim().
                item.values[key]?.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '') ?? '',
              ]),
            ),
          }
        : {}),
    };
    lastReadRecord = readRecord;
    lastLiveScope = readScope;
    if (selected) records.push(readRecord);
    if (transientReadScope) rules.releaseListReadScope(readScope, selected, displayValues);
    if (pageComplete()) break;
  }
  if (source) readCount = source.position - startPosition;
  if (plainTailInput && lastReadRecord) {
    // No per-row observer exists in this plan. Still leave the exact last active
    // guest column binding for subsequent host/API work, including refreshes.
    rules.initialize(table, plainTailInput, lastReadRecord.values, plainTailInput);
    rules.markColumnRead(
      lastReadRecord.values,
      table.fields.map((field) => table.id + '.' + field.id),
    );
    rules.run([], 'plain list read');
    rules.releaseListReadScope(lastReadRecord.values);
  }
  // XF310 header AS keeps the cursor's final row, not the filtered/display tail.
  readCompleted?.(lastReadRecord, lastLiveScope);
  const choices = view((db) => screenChoices(db, document, table, fn));
  const continuation = pagedRead
    ? {
        readCount,
        hasMore: source!.position < total,
        pagedRead: true,
        loadedCount: records.length,
        missingCount: source!.missing,
      }
    : nativeHeaderRead
      ? { readCount }
      : ['XF100', 'XF110'].includes(fn.type)
        ? { readCount, ...(block ? { hasMore: (query.offset ?? 0) + readCount < total } : {}) }
        : {};
  // Predicates already ran in source order before each REFLECT. Only ordering
  // remains here: filtering again would compare against the final reflected values.
  // XF300 appends source-order snapshots while reading; it sorts only after header AS.
  if (nativeHeaderRead)
    return {
      records,
      total,
      offset: query.offset ?? 0,
      limit,
      filterDefaults,
      filterPromptLists,
      fieldChoices: choices,
      ...continuation,
    };
  const evaluatedOrder = evaluated ? { ...evaluated, where: '', params: [] } : undefined;
  if (['XF100', 'XF110'].includes(fn.type) && !block) {
    const selected = evaluatedOrder
      ? selectEvaluated(records, evaluatedOrder, 0, -1)
      : { records, total };
    const offset = fullList ? 0 : (query.offset ?? 0);
    return {
      ...selected,
      records: fullList ? selected.records : selected.records.slice(offset, offset + 50),
      offset,
      limit: fullList ? selected.records.length : 50,
      filterDefaults,
      filterPromptLists,
      fieldChoices: choices,
      ...continuation,
    };
  }
  if (evaluatedOrder)
    return {
      ...selectEvaluated(
        records,
        evaluatedOrder,
        nativeHeaderRead || ['XF100', 'XF110'].includes(fn.type) ? 0 : (query.offset ?? 0),
        pagedRead ? -1 : limit,
      ),
      ...(block ? { total } : {}),
      offset: query.offset ?? 0,
      limit,
      filterDefaults,
      filterPromptLists,
      fieldChoices: choices,
      ...continuation,
    };
  return {
    records,
    total,
    offset: query.offset ?? 0,
    limit,
    filterDefaults,
    filterPromptLists,
    fieldChoices: choices,
    ...continuation,
  };
}
export function applicationRecord(db: DatabaseSync, functionId: string, key: RecordValues) {
  const { document, table, fn } = context(db, functionId);
  return withRules(db, document, fn, (rules) => {
    if (['XF300', 'XF310'].includes(fn.type))
      return loadHeader(db, rules, document, table, fn, key);
    return readApplicationRecord(db, rules, document, table, fn, key);
  });
}

function readApplicationRecord(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  key: RecordValues,
): AppRecord;
function readApplicationRecord(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  key: RecordValues,
  ending: SyncReadEnding,
): AppRecord | undefined;
function readApplicationRecord(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  key: RecordValues,
  ending?: SyncReadEnding,
): AppRecord | undefined {
  return runRuleSteps(
    rules,
    readApplicationRecordSteps(db, rules, document, table, fn, key, ending),
  );
}

function* readApplicationRecordSteps(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  key: RecordValues,
  ending?: SyncReadEnding,
): RuleSteps<AppRecord | undefined> {
  const scope: RecordValues = {};
  const lookup = ending ? functionKeyFields(fn, table) : primaryKey(table);
  const prepared = yield [table, fn, key, 'BR', '', undefined, scope];
  let item: AppRecord;
  try {
    item = rules.listReadView(db, (view) =>
      record(
        view,
        document,
        table,
        rawRecord(
          view,
          document,
          table,
          Object.fromEntries(lookup.map((id) => [id, prepared[id] ?? null])),
          fn,
          ending ? lookup : undefined,
          fn.type === 'XF200' ? rules : undefined,
        ),
      ),
    );
  } catch (error) {
    if (!ending || !(error instanceof RecordReadMiss)) throw error;
    ending.missing(error.message);
    return;
  }
  for (const field of table.fields.filter((field) => field.virtual))
    item.values[field.id] = prepared[field.id] ?? null;
  const values = yield* readValueSteps(
    db,
    rules,
    document,
    table,
    fn,
    item.values,
    undefined,
    scope,
  );
  if (ending?.isClosed()) return;
  return {
    ...item,
    values,
    fieldStates: offeredStates(rules, scope),
    fieldChoices: rules.listReadView(db, (view) => screenChoices(view, document, table, fn)),
  };
}

/** A server-owned single-record invocation. Its VM survives every browser input wait. */
export class RecordInvocation {
  private ctx: WriteContext;
  readonly rules: RuleExecution;
  private scope: RecordValues = {};
  private before: AppRecord | null = null;
  private mode: RecordDialog['mode'];
  private supplied = new Set<string>();
  private buttonParameters: ScriptParameters = {};
  private readOnAdd = false;
  private closing = false;
  private initialMessage: string | undefined;
  private readonly insertChoiceFields = new Set<string>();
  private readonly textChoiceKeys = new Set<string>();
  private readonly fixedChoiceOffers: FieldChoiceMap = {};
  private scriptedReferenceListStaticEditable: Record<string, boolean> = {};

  private get choiceSources() {
    return new Set([...this.insertChoiceFields, ...this.textChoiceKeys]);
  }

  get isClosing() {
    return this.closing;
  }

  requestClose() {
    this.closing = true;
    // XF200.cancelWithMessage displays its diagnostic separately; only code changes.
    this.rules.mergeReturnMap({
      RETURN_CODE: this.mode === 'DISPLAY' ? '01' : this.mode === 'EDIT' ? '21' : '11',
    });
  }
  private tabs: NonNullable<RecordDialog['tabs']> = [];
  private tab = '';
  private lists: NonNullable<RecordDialog['recordLists']> = {};
  private captions: Record<string, string> = {};
  private selectedList?: { source: string; candidate: { label: string; key: RecordValues } };

  constructor(
    private db: DatabaseSync,
    functionId: string,
    private parameters: ScriptParameters,
    transfer?: MapTransfer,
    private readonly retained?: Readonly<{
      rules: (document: ModelDocument) => RuleExecution;
      onFault: (error: unknown) => void;
      onStatementRejected: (error: Error) => void;
      project: <T>(work: () => T) => T;
    }>,
  ) {
    this.ctx = context(db, functionId);
    this.ctx = {
      ...this.ctx,
      fn: { ...this.ctx.fn, buttons: buttonDefinitions(this.ctx.document, this.ctx.fn) },
    };
    const { document, fn, table } = this.ctx;
    if (fn.type !== 'XF200') fail('単票の機能を指定してください。');
    this.rules =
      retained?.rules(document) ?? new RuleExecution(db, document, fn.id, parameters, transfer);
    const completeKey = functionKeyFields(fn, table).every(
      (id) =>
        parameters[table.id + '.' + id] != null ||
        (Object.hasOwn(parameters, id) && parameters[id] != null),
    );
    const requested = parameters.INSTANCE_MODE;
    try {
      const layout = recordTabs(fn, parameters);
      this.tabs = layout.tabs;
      this.tab = layout.tab;
    } catch (error) {
      fail((error as Error).message);
    }
    if (
      Object.hasOwn(parameters, 'INSTANCE_MODE') &&
      (requested == null || !['ADD', 'EDIT', 'INQ'].includes(String(requested)))
    )
      fail('単票のINSTANCE_MODEはADD/EDIT/INQで指定してください。');
    this.closing = !!requested && requested !== 'ADD' && !completeKey;
    // Explicit ADD fetches through BR even when that rule must supply the initial keys.
    // Only implicit creation (no complete key and no INSTANCE_MODE) skips the read.
    this.readOnAdd = requested === 'ADD';
    this.mode = this.closing
      ? 'EDIT'
      : requested === 'ADD' || !completeKey
        ? 'ADD'
        : requested === 'EDIT'
          ? 'EDIT'
          : 'DISPLAY';
    for (const item of fn.fields) {
      const caption =
        item.caption ||
        optionArgument(item.options, 'CAPTION') ||
        sourceField(document, table, item.source)?.field.name ||
        item.source;
      const match = /^SESSION_ATTRIBUTE:([^:]+)$/.exec(caption);
      this.captions[item.source] = match
        ? String(runtimeSession(db).attributes[match[1]!.trim()] ?? '')
        : caption;
    }
  }

  // The receiver's guarded Map writer has already set 99. Unlike the
  // exception helpers and the write tail, the setter itself never rewinds.
  signalRetainedClose() {
    if (!this.retained) throw terminalHostError(new Error('No retained XF200 receiver.'));
    this.closing = true;
  }

  async open() {
    const { document, fn, table } = this.ctx;
    // XF200 sets the initial return code from its panel mode before opening the record.
    this.rules.mergeReturnMap({
      RETURN_CODE: this.mode === 'DISPLAY' ? '00' : this.mode === 'EDIT' ? '21' : '11',
    });
    if (this.closing) return;
    if (this.mode !== 'DISPLAY') assertMainWrite(this.db, document.id, table, 'XF200');
    const keyChoices: Record<string, InsertKeySelector> = Object.create(null);
    const keys = new Set([
      ...functionKeyFields(fn, table),
      ...table.keys.flatMap(({ fields }) => fields),
    ]);
    for (const field of table.fields) {
      const source = table.id + '.' + field.id;
      const item = fn.fields.find((field) => field.source === source);
      if (!item) continue;
      const kind = recordInput(field, item).kind;
      const blank = { value: null, code: '' };
      if (kind === 'choice' || kind === 'list' || kind === 'boolean') {
        const codes: string[] = [];
        const choices = fieldChoices(this.db, document, field, false, true, codes);
        const checkbox =
          kind === 'boolean' && !!optionArgument(field.attributes.TypeOptions ?? '', 'BOOLEAN');
        if (!choices || (choices.kind === 'boolean' && !checkbox)) continue;
        this.fixedChoiceOffers[source] = choices;
        // Keep native item text and the Web draft separate. Normalize only
        // after taking the item from the original VALUES/KUBUN order.
        keyChoices[source] = {
          kind: checkbox ? 'checkbox' : 'choice',
          items: [
            ...(!checkbox && field.nullable ? [blank] : []),
            ...choices.items.map(({ value }, i) => ({ value, code: codes[i]! })),
          ],
        };
      } else if (keys.has(field.id) && kind === 'fyear') {
        const year = new Date().getFullYear();
        keyChoices[source] = {
          kind,
          items: [
            blank,
            ...Array.from({ length: 41 }, (_, i) => String(year - 30 + i))
              .concat('9999')
              .map((code) => ({ value: code, code })),
          ],
        };
      } else if (keys.has(field.id) && kind === 'mseq') {
        keyChoices[source] = {
          kind,
          items: Array.from({ length: 13 }, (_, i) => ({ value: String(i), code: String(i) })),
        };
      } else if (keys.has(field.id) && kind === 'ymonth') {
        keyChoices[source] = { kind, items: [blank] };
      } else {
        // An XFTextField used as a list still owns a separate backing text.
        if (kind === 'text' && keys.has(field.id) && ['CHAR', 'TEXT'].includes(field.type))
          this.textChoiceKeys.add(source);
        continue;
      }
      this.insertChoiceFields.add(source);
    }
    this.rules.configureInsertKeyChoices(keyChoices, [...this.textChoiceKeys]);
    const input = this.parameterInput(this.parameters);
    const fetch = this.mode !== 'ADD' || this.readOnAdd;
    if (!fetch) {
      const choices = screenChoices(this.db, document, table, fn);
      for (const field of table.fields) {
        const source = table.id + '.' + field.id;
        const choice = choices[source];
        if (this.insertChoiceFields.has(source)) continue;
        if (input[field.id] === null && choice && !autoNumberId(field))
          input[field.id] =
            choice.kind === 'boolean'
              ? choice.items[1]!.value
              : field.nullable
                ? null
                : choice.items[0]!.value;
      }
    }
    if (!fetch || this.insertChoiceFields.size) {
      this.scope = Object.fromEntries(
        Object.entries(input).map(([key, value]) => [table.id + '.' + key, value]),
      );
      this.rules.initialize(table, input, this.scope);
      this.initializeChoiceFields(input);
      if (!fetch) this.rules.initializeOldForCreate(this.scope, table);
    }
    if (fetch) await this.fetch(input);
    // A local fetch close does not return from the explicit EDIT/ADD setup.
    if (this.closing && !this.retained) return;
    if (this.mode !== 'DISPLAY') await this.initializeInput(false, true);
    if (this.closing && this.retained) {
      if (this.mode === 'EDIT') this.normalizeRetainedValidationClose();
      return;
    }
    this.rules.clearErrors(this.scope);
    this.buttonParameters = this.retainedRead(() => this.rules.parameterMap());
    if (
      document.sourceTree &&
      disabledButtonNumbers(this.buttonParameters.DISABLED_BUTTON_LIST).size &&
      fn.buttons.some(
        (button) =>
          !button.attributes && button.number === undefined && button.position === undefined,
      )
    )
      fail('元定義からボタン番号を復元できません。Editorでボタン番号を設定してください。');
    // XF200 consumes from the shared argument Map only after initialization rules.
    // Its start-of-execute return copy retains this key.
    this.initialMessage = this.rules.consumeInitialMessage();
  }

  private initializeChoiceFields(input: RecordValues) {
    const { table, fn } = this.ctx;
    const supplied: RecordValues = {},
      defaults: RecordValues = {},
      nullDefaults: RecordValues = {},
      argumentsOrAuto: RecordValues = {};
    const promptLists: RecordValues = {};
    for (const field of table.fields) {
      const source = table.id + '.' + field.id;
      if (!this.insertChoiceFields.has(source)) continue;
      // XF200:402–412 only assigns unqualified, non-null primary arguments.
      const initial = Object.hasOwn(this.parameters, field.id) ? this.parameters[field.id] : null;
      if (initial != null) supplied[source] = this.fieldArgument(source, initial);
      // XF200:1269–1286, initial value or selection. A native auto field uses
      // the marker even when its caller provided a value.
      if (autoNumberId(field) || recordAutoDetailField(table) === field.id)
        argumentsOrAuto[source] = '*AUTO';
      else if (Object.hasOwn(this.parameters, field.id))
        argumentsOrAuto[source] = this.fieldArgument(source, initial);
      else if (this.supplied.has(source) && this.mode === 'ADD' && !this.readOnAdd)
        argumentsOrAuto[source] = input[field.id] ?? null; // Existing qualified ADD draft API.
      else {
        const kind = recordInput(
          field,
          fn.fields.find((item) => item.source === source)!,
        ).kind;
        if (kind === 'choice' || kind === 'list') defaults[source] = null;
        else nullDefaults[source] = null;
      }
      const item = fn.fields.find((item) => item.source === source)!;
      if (optionTokens(item.options).includes('PROMPT_LIST')) promptLists[source] = null;
    }
    this.rules.applyInsertKeyChoices(this.scope, supplied, 'assignment');
    this.rules.applyInsertKeyChoices(this.scope, defaults, 'default');
    this.rules.applyInsertKeyChoices(this.scope, nullDefaults, 'argument');
    this.rules.applyInsertKeyChoices(this.scope, argumentsOrAuto, 'assignment');
    // This is a setter, not a display refresh, and runs for fixed VALUES/KUBUN
    // too. Preserve exactly one initialization pass, before BR or initial BC.
    this.rules.applyInsertKeyChoices(this.scope, promptLists, 'internal');
  }

  private fieldArgument(source: string, value: unknown) {
    if (value == null) return null;
    if (!isLongTransfer(value) && !['string', 'number', 'boolean'].includes(typeof value))
      fail('項目への引数を確認してください: ' + source);
    return isLongTransfer(value) ? value.$xteaLong : String(value);
  }

  private parameterInput(parameters: ScriptParameters) {
    const { table } = this.ctx;
    const input: RecordValues = Object.create(null);
    for (const field of table.fields) {
      const source = table.id + '.' + field.id;
      const value = Object.hasOwn(parameters, source)
        ? parameters[source]
        : Object.hasOwn(parameters, field.id)
          ? parameters[field.id]
          : null;
      input[field.id] = this.fieldArgument(source, value);
      if (value != null) this.supplied.add(source);
    }
    return input;
  }

  private retainedRead<T>(work: () => T): T {
    return this.retained ? this.retained.project(work) : work();
  }

  private async fetch(input: RecordValues) {
    try {
      await this.fetchRecord(input);
    } catch (error) {
      if (!this.retained) throw error;
      this.retained.onFault(error);
    }
  }

  private async fetchRecord(input: RecordValues) {
    const { document, fn, table } = this.ctx;
    const sources = this.choiceSources;
    const keys = functionKeyFields(fn, table);
    const assertMseqSelection = (values: RecordValues, codes: RecordValues) => {
      for (const id of keys) {
        const field = table.fields.find((field) => field.id === id);
        const item = fn.fields.find((field) => field.source === table.id + '.' + id);
        const source = table.id + '.' + id;
        if (!field || !item || recordInput(field, item).kind !== 'mseq' || codes[source] != null)
          continue;
        const text = sqlTemporalDigits(values[id] == null ? '' : String(values[id]));
        if (!/^[+-]?\d+$/.test(text)) continue;
        const index = Number(text);
        if (
          Number.isSafeInteger(index) &&
          index >= -2147483648 &&
          index <= 2147483647 &&
          (index < 0 || index > 12)
        )
          throw new StorageError('MSEQ component selection index is out of range.', 422, source);
      }
    };
    if (sources.size) {
      input = this.rules.loadInsertKeyChoices(table, input, this.scope, sources, 'parameters');
      // XF200:1190–1191 copies the qualified argument, not the selected item,
      // to the live argument map. BR sees both the native field and that map.
      this.rules.copyQualifiedParameters(
        table.fields
          .map(({ id }) => ({ key: id, source: table.id + '.' + id }))
          .filter(({ source }) => sources.has(source)),
      );
    }
    assertMseqSelection(input, this.rules.insertKeyChoiceCodes(this.scope));
    const prepared = await this.rules.evaluateAsync(
      table,
      fn,
      input,
      'BR',
      '',
      undefined,
      this.scope,
    );
    if (this.closing && !this.retained) return;
    const codes = this.rules.insertKeyChoiceCodes(this.scope);
    assertMseqSelection(prepared, codes);
    const lookup = Object.fromEntries(
      keys.map((id) => {
        const source = table.id + '.' + id;
        const code = codes[source];
        const field = table.fields.find((field) => field.id === id)!;
        const screenField = fn.fields.find((item) => item.source === source);
        if (code == null && screenField && recordInput(field, screenField).kind === 'mseq') {
          const text = sqlTemporalDigits(prepared[id] == null ? '' : String(prepared[id]));
          let index = 0;
          if (/^[-+]?\d+$/.test(text)) {
            const parsed = BigInt(text);
            if (parsed >= -2147483648n && parsed <= 2147483647n) index = Number(parsed);
          }
          return [id, String(index)];
        }
        // Native SELECT reads the component after arguments and BR setters.
        // Keep the pre-U4 draft lookup only when no component code survives.
        return [id, code ?? prepared[id] ?? null];
      }),
    );
    try {
      this.before = record(
        this.db,
        document,
        table,
        rawRecord(
          this.db,
          document,
          table,
          lookup,
          fn,
          keys,
          this.rules,
          false,
          (table, id, value) =>
            codes[table.id + '.' + id] != null
              ? boundNativeValue(table, id, value)
              : boundValue(table, id, value),
        ),
      );
    } catch (error) {
      if (!(error instanceof StorageError) || error.status !== 404) throw error;
      if (this.retained && !(error instanceof RecordReadMiss)) throw error;
      this.closing = true;
      this.rules.mergeReturnMap({
        RETURN_CODE: '01',
        ...(this.rules.generatedReadFailures ? {} : { RETURN_MESSAGE: error.message }),
      });
      return;
    }
    let values = { ...this.before.values };
    for (const field of table.fields.filter((field) => field.virtual))
      values[field.id] = prepared[field.id] ?? null;
    if (sources.size)
      values = this.rules.loadInsertKeyChoices(table, values, this.scope, sources, 'resultSet');
    this.scope = await runRuleStepsAsync(
      this.rules,
      readValueSteps(this.db, this.rules, document, table, fn, values, undefined, this.scope),
    );
  }

  callTarget(id: string) {
    const button = this.dialog().buttons.find(
      (button) => button.id === id && button.enabled && button.action === 'call',
    );
    if (!button) fail('この単票では実行できない呼出です。');
    const index = Number(id.slice('definition-'.length));
    return headerCallTarget(
      this.ctx.fn.buttons[index]!.action.slice(5, -1),
      this.rules.parameterMap(),
      true,
    );
  }

  async afterCall(result: ScriptParameters) {
    const route = result.RETURN_TO == null ? '' : String(result.RETURN_TO);
    // returnTo closes before the child code is copied, but does not return from CALL.
    // Normalize the pre-child code at that close only; execute returns the resulting Map
    // after CALL finishes, without another closeFunction (XF200.java:884–915,1818–1862).
    const routedClose = !!route && this.promptReturnTo(route);
    this.rules.mergeReturnMap({
      RETURN_CODE: String(result.RETURN_CODE ?? '00'),
    });
    if (['10', '20'].includes(String(result.RETURN_CODE)))
      await this.fetch(this.parameterInput(this.retainedRead(() => this.rules.parameterMap())));
    return {
      close: routedClose || this.closing,
      returnMap: this.retainedRead(() => (routedClose ? this.rules.returnMap() : this.closed())),
    };
  }

  private currentRecordListControls(): RecordDialog['controls'] {
    return this.dialog(undefined, 'error', false).controls;
  }

  private async initializeInput(
    checkErrors = false,
    initialRecordReferences = false,
    visibleAction = false,
  ) {
    let listControls: RecordDialog['controls'] | undefined;
    try {
      this.rules.states(this.scope, true);
      listControls = this.currentRecordListControls();
      this.rules.setScriptedReferenceListContext(
        listControls,
        visibleAction,
        this.scriptedReferenceListStaticEditable,
      );
      await this.initializeRecordInput(checkErrors, initialRecordReferences);
    } catch (error) {
      if (!this.retained) throw error;
      this.retained.onFault(error);
      const { table } = this.ctx;
      this.rules.collectAfterScriptError(table, localValues(table, this.scope), this.scope);
    } finally {
      if (visibleAction && listControls)
        this.rules.setScriptedReferenceListContext(
          listControls,
          false,
          this.scriptedReferenceListStaticEditable,
        );
    }
  }

  private async initializeRecordInput(checkErrors: boolean, initialRecordReferences: boolean) {
    const { document, fn, table } = this.ctx;
    await runRuleStepsAsync(
      this.rules,
      referenceSteps(
        this.db,
        this.rules,
        document,
        table,
        localValues(table, this.scope),
        fn,
        {},
        this.mode === 'EDIT' ? 'BU' : 'BC',
        this.before?.values,
        undefined,
        this.scope,
        undefined,
        true,
        checkErrors,
        undefined,
        [],
        true,
        undefined,
        [],
        false,
        initialRecordReferences,
      ),
    );
  }

  dialog(
    message: string | undefined = undefined,
    messageKind: RecordDialog['messageKind'] = 'error',
    includeRecordLists = true,
  ): RecordDialog {
    const { document, fn, table } = this.ctx;
    const states = this.rules.states(this.scope);
    const choices = { ...screenChoices(this.db, document, table, fn), ...this.fixedChoiceOffers };
    const choiceSources = Object.keys(this.fixedChoiceOffers);
    const controls: RecordDialog['controls'] = {};
    this.scriptedReferenceListStaticEditable = {};
    for (const item of fn.fields) {
      const resolved = sourceField(document, table, item.source);
      if (!resolved) continue;
      const state = states[item.source.replace('.', '_')];
      const local = !resolved.reference && resolved.table.id === table.id;
      const detailNumber = local && recordAutoDetailField(table) === resolved.field.id;
      const input = recordInput(resolved.field, item);
      const staticInteractive =
        this.mode !== 'DISPLAY' &&
        recordFieldVisible(item) &&
        !detailNumber &&
        (!item.tab || !!this.tabs.find((tab) => tab.id === item.tab)?.enabled) &&
        !(
          this.mode === 'EDIT' &&
          ['T', 'true'].includes(resolved.field.attributes.NoUpdate ?? '') &&
          !['list', 'prompt'].includes(input.kind)
        ) &&
        !/(?:^|,)(?:NO_EDIT|NON_EDITABLE)(?:,|$)/.test(item.options) &&
        !(
          local &&
          this.mode === 'EDIT' &&
          [...primaryKey(table), ...functionKeyFields(fn, table)].includes(resolved.field.id)
        ) &&
        !(
          local &&
          (this.mode === 'ADD' || this.mode === 'COPY') &&
          (autoNumberId(resolved.field) || this.supplied.has(item.source))
        );
      const staticallyEditable =
        staticInteractive &&
        (local ||
          (input.kind === 'list' &&
            (!!choices[item.source] || optionTokens(item.options).includes('PROMPT_LIST')))) &&
        !input.promptCodeText &&
        (input.kind !== 'binary' || nativeBinaryType(resolved.field.type));
      this.scriptedReferenceListStaticEditable[item.source] = staticallyEditable;
      const interactive =
        staticInteractive && (state?.visible ?? true) && (state?.editable ?? true);
      controls[item.source] = {
        editable:
          interactive &&
          (local ||
            (input.kind === 'list' &&
              (!!choices[item.source] || optionTokens(item.options).includes('PROMPT_LIST')))) &&
          !input.promptCodeText &&
          (input.kind !== 'binary' || nativeBinaryType(resolved.field.type)),
        selectable:
          interactive &&
          (state?.enabled ?? true) &&
          (item.options.includes('PROMPT_CALL(') ||
            optionTokens(item.options).includes('PROMPT_LIST') ||
            local),
        enabled: state?.enabled ?? true,
        visible: recordFieldVisible(item) && (state?.visible ?? true),
        warning: state?.warning || '',
        error: state?.error ?? '',
        invalid: state?.invalid ?? false,
        color: state?.color ?? 'black',
      };
      const inputKind = input.kind;
      if (!choices[item.source] && inputKind === 'mseq') {
        const first = document.attributes.VariantsTable
          ? Number(systemVariant(this.db, document, 'FIRST_MONTH')?.TXVALUE ?? 1)
          : 1;
        if (!Number.isInteger(first) || first < 1 || first > 12)
          fail('FIRST_MONTHは1から12で指定してください。');
        choices[item.source] = {
          kind: 'values',
          items: Array.from({ length: 13 }, (_, index) => ({
            value: String(index),
            label: index === 0 ? '指定なし' : String(((first + index - 2) % 12) + 1) + '月度',
          })),
        };
      }
      if (state?.valueList?.length)
        choices[item.source] = {
          kind: 'values',
          items: state.valueList.map((value) => ({
            value:
              value === ''
                ? ''
                : this.textChoiceKeys.has(item.source)
                  ? value
                  : resolved.field.type === 'CHAR'
                    ? unpadChar(value)
                    : (normalizeFieldValue(resolved.field, value) ?? ''),
            label: value,
          })),
        };
    }
    this.lists = {};
    if (includeRecordLists) {
      for (const item of fn.fields) {
        const resolved = sourceField(document, table, item.source);
        if (
          resolved?.reference &&
          recordInput(resolved.field, item).kind === 'list' &&
          !choices[item.source]
        ) {
          try {
            this.lists[item.source] = recordListCandidates(
              this.db,
              document,
              table,
              fn,
              item.source,
              this.scope,
              controls,
            );
          } catch (error) {
            if (
              !(error instanceof StorageError) ||
              error.message !== RECORD_LIST_CANDIDATE_LIMIT_MESSAGE
            )
              throw error;
            this.lists[item.source] = [];
            const control = controls[item.source];
            if (control)
              control.error = control.error ? control.error + ' ' + error.message : error.message;
          }
        }
      }
    }
    for (const item of fn.fields) {
      if (!optionTokens(item.options).includes('PROMPT_LIST')) continue;
      const resolved = sourceField(document, table, item.source);
      if (resolved?.reference || choices[item.source] || this.lists[item.source]) continue;
      const control = controls[item.source];
      if (control) {
        control.editable = false;
        control.selectable = false;
        control.error =
          control.error ||
          'PROMPT_LISTには固定候補または参照項目を指定してください: ' + item.source;
      }
    }
    const writable =
      !table.attributes.DB &&
      !['T', 'true'].includes(table.attributes.NoUpdate ?? '') &&
      this.parameters.INSTANCE_MODE !== 'INQ';
    const buttons = recordButtons(fn, this.mode, this.buttonParameters, writable);
    return {
      kind: 'record',
      buttonsWritable: writable && this.buttonParameters.INSTANCE_MODE !== 'INQ',
      functionId: fn.id,
      title: fn.name,
      message: message ?? this.initialMessage ?? String(fn.attributes.InitialMsg ?? ''),
      messageKind,
      options: [],
      fields: [],
      mode: this.mode,
      values: { ...this.scope },
      controls,
      choices,
      ...(choiceSources.length
        ? { choiceItems: this.rules.recordChoiceItems(this.scope, choiceSources) }
        : {}),
      tabs: this.tabs,
      tab: this.tab,
      recordLists: this.lists,
      captions: this.captions,
      buttons,
      actions: [
        ...new Set(
          buttons.flatMap((button) =>
            button.enabled &&
            button.action &&
            button.action !== 'close' &&
            button.action !== 'call' &&
            button.action !== 'output'
              ? [button.action]
              : [],
          ),
        ),
      ],
    };
  }

  /** Validate the action and capture any offered candidate before adopting the draft. */
  acceptReply(input: ExecutionReply, dialog: RecordDialog) {
    const action = input.action ?? 'save';
    const source = input.source ?? '';
    if (action === 'call' || action === 'recordButton') this.callTarget(source);
    else if (action === 'recordTab') this.validateTab(source);
    else if (action === 'recordList')
      this.validateList(source, input.choice, this.retained ? dialog : undefined);
    else if (action === 'recordZip') this.validateZip(source);
    else if (action === 'prompt' || action === 'reference') this.selection(action, source);
    else if (!dialog.actions.some((offered) => offered === action))
      fail('この単票では実行できない操作です。');
    this.accept(input.values, input.binaryInputs, input.recordChoiceItems);
  }

  accept(
    values: ScriptParameters,
    binaryInputs: string[] = [],
    choiceItems: Record<string, number> = {},
  ) {
    const offered = this.dialog();
    for (const [source, index] of Object.entries(choiceItems)) {
      const control = offered.controls[source];
      const choices = this.fixedChoiceOffers[source];
      const expected = index === -1 ? null : choices?.items[index]?.value;
      if (
        !Object.hasOwn(this.fixedChoiceOffers, source) ||
        !control?.editable ||
        !control.enabled ||
        !Number.isInteger(index) ||
        index < -1 ||
        !Object.hasOwn(values, source) ||
        expected === undefined ||
        values[source] !== expected
      )
        fail('提示したリスト候補を選択してください: ' + source, source);
    }
    if (new Set(binaryInputs).size !== binaryInputs.length)
      fail('同じバイナリ項目は重複して指定できません。');
    for (const source of binaryInputs) {
      const field = sourceField(this.ctx.document, this.ctx.table, source)?.field;
      const control = offered.controls[source];
      if (
        !field ||
        !nativeBinaryType(field.type) ||
        !control?.editable ||
        !control.enabled ||
        !Object.hasOwn(values, source)
      )
        fail('変更できないバイナリ項目です: ' + source, source);
    }
    const accepted: RecordValues = {};
    const companionSetters: RecordValues = {};
    // A BYTEA chooser writes its companion even when that field is hidden or
    // read-only. Grant only the exact companion of a submitted, currently
    // editable binary field; never let a client forge unrelated hidden fields.
    const companions = new Map<string, Set<string>>();
    for (const [source, value] of Object.entries(values)) {
      const resolved = sourceField(this.ctx.document, this.ctx.table, source);
      const control = offered.controls[source];
      if (
        !resolved ||
        !nativeBinaryType(resolved.field.type) ||
        !control?.editable ||
        !control.enabled
      )
        continue;
      if (value !== null && typeof value !== 'string')
        fail('入力項目の形式を確認してください: ' + source, source);
      normalizeFieldValue({ ...resolved.field, nullable: true }, value as string | null);
      const id =
        resolved.field.type === 'BYTEA' ? resolved.field.attributes.ByteaTypeField : undefined;
      const companion =
        id && nativeXf200ByteaCompanionSource(this.ctx.document, this.ctx.fn, this.ctx.table, id);
      if (companion && companion !== source && Object.hasOwn(values, companion)) {
        const binaries = companions.get(companion) ?? new Set<string>();
        binaries.add(source);
        companions.set(companion, binaries);
      }
    }
    for (const [source, value] of Object.entries(values)) {
      if (!Object.hasOwn(this.scope, source) || (value !== null && typeof value !== 'string'))
        fail('入力項目の形式を確認してください: ' + source, source);
      const control = offered.controls[source];
      const binaries = companions.get(source);
      const fileChanged =
        binaries !== undefined &&
        [...binaries].some(
          (binary) => binaryInputs.includes(binary) || values[binary] !== this.scope[binary],
        );
      const validExtension =
        typeof value === 'string' &&
        validByteaExtension(value) &&
        (binaries === undefined ||
          [...binaries].some((binary) => values[binary] !== null) ||
          value === '');
      const companionSetter =
        this.insertChoiceFields.has(source) &&
        fileChanged &&
        validExtension &&
        !Object.hasOwn(choiceItems, source);
      if (!control?.editable || !control.enabled || companionSetter) {
        if (binaries !== undefined && fileChanged) {
          if (!validExtension) fail('BYTEA型項目を確認してください: ' + source, source);
          (companionSetter ? companionSetters : accepted)[source] = value;
        } else if (value !== this.scope[source]) fail('変更できない項目です: ' + source, source);
        continue;
      }
      const resolved = sourceField(this.ctx.document, this.ctx.table, source)!;
      const item = this.ctx.fn.fields.find((item) => item.source === source)!;
      const internal = recordInternalValue(resolved.field, item, value as string | null);
      // A full browser draft echoes every field. Only a candidate index (or a
      // changed legacy scalar) is evidence of a new selection. A BYTEA edit
      // is instead a typeField.setValue above (XFUtility:4028–4044,4077–4082).
      if (internal === this.scope[source] && !Object.hasOwn(choiceItems, source)) continue;
      if (internal !== this.scope[source]) {
        // A checkbox click represents one of its two positions. A literal
        // set by a script can still be echoed without becoming a new click.
        const choices = offered.choices[source];
        if (
          internal !== null &&
          ((this.insertChoiceFields.has(source) && choices?.kind === 'boolean') ||
            (this.textChoiceKeys.has(source) && choices?.kind === 'values')) &&
          !choices.items.some((item) => item.value === internal)
        )
          fail('定義された候補から選択してください: ' + source, source);
        const error = recordInputError(resolved.field, item, internal);
        if (error) fail(error, source);
      }
      accepted[source] = internal;
    }
    // The whole request is checked before applying any value.
    this.applyDraftValues(accepted, 'selection', choiceItems);
    this.applyDraftValues(companionSetters);
    this.rules.applyBinaryInputs(this.scope, binaryInputs);
  }

  private applyDraftValues(
    values: RecordValues,
    origin: 'selection' | 'assignment' = 'assignment',
    items?: Record<string, number>,
  ) {
    Object.assign(this.scope, values);
    const sources = this.choiceSources;
    if (sources.size)
      this.rules.applyInsertKeyChoices(
        this.scope,
        Object.fromEntries(Object.entries(values).filter(([source]) => sources.has(source))),
        origin,
        items,
      );
  }

  validateTab(id: string) {
    if (!this.tabs.some((tab) => tab.id === id && tab.enabled))
      fail('このタブは選択できません: ' + id);
  }

  selectTab(id: string) {
    this.validateTab(id);
    this.tab = id;
  }

  revealError(field?: string) {
    const states = this.rules.states(this.scope);
    const item = this.ctx.fn.fields.find(
      (item) =>
        item.tab &&
        this.tabs.some((tab) => tab.id === item.tab && tab.enabled) &&
        (item.source === field ||
          item.source === this.ctx.table.id + '.' + field ||
          !!states[item.source.replace('.', '_')]?.error),
    );
    if (item?.tab) this.tab = item.tab;
  }

  validateZip(source: string) {
    const { document, fn, table } = this.ctx;
    const item = fn.fields.find((item) => item.source === source);
    const field = sourceField(document, table, source)?.field;
    const control = this.dialog().controls[source];
    const predecessor = recordZipPredecessor(fn, source);
    if (
      !item ||
      !field ||
      !recordInput(field, item).types.includes('ZIPADRS') ||
      !control?.visible ||
      !control.editable ||
      !control.enabled ||
      !predecessor
    )
      fail('この項目から住所を検索できません: ' + source);
    return predecessor;
  }

  lookupZip(source: string) {
    const predecessor = this.validateZip(source);
    const zip = this.scope[predecessor];
    if (!zip) return; // Native button does not call the service for an empty predecessor.
    const address = sessionApi(this.db, this.ctx.document).getAddressFromZipNo!(zip);
    if (typeof address === 'string' && address) this.applyDraftValues({ [source]: address });
  }

  validateList(source: string, choice?: number, dialog = this.dialog()) {
    if (!dialog.controls[source]?.selectable || !dialog.recordLists?.[source])
      fail('この項目からリストを選択できません: ' + source);
    if (choice !== undefined && !dialog.recordLists[source]![choice])
      fail('提示したリスト候補を選択してください。');
    this.selectedList =
      choice === undefined
        ? undefined
        : { source, candidate: structuredClone(dialog.recordLists[source]![choice]!) };
  }

  chooseList(source: string, choice?: number) {
    if (choice === undefined) return; // Refresh candidates using the newly accepted dependencies.
    const selected = this.selectedList;
    this.selectedList = undefined;
    if (!selected || selected.source !== source) fail('提示したリスト候補を選択してください。');
    const candidate = selected.candidate;
    const offered = this.dialog();
    if (
      !offered.recordLists?.[source]?.some(
        (item) => JSON.stringify(item) === JSON.stringify(candidate),
      )
    )
      fail('依存項目が変わりました。候補を更新して選び直してください。');
    for (const [name, value] of Object.entries(candidate.key)) {
      const resolved = sourceField(this.ctx.document, this.ctx.table, name)!;
      if (value !== this.scope[name] && !resolved.reference) {
        const item = this.ctx.fn.fields.find((item) => item.source === name);
        if (
          (this.mode === 'EDIT' &&
            [
              ...primaryKey(this.ctx.table),
              ...functionKeyFields(this.ctx.fn, this.ctx.table),
            ].includes(resolved.field.id)) ||
          (item && recordFieldVisible(item) && !offered.controls[name]?.editable)
        )
          fail('変更できないリスト依存項目です: ' + name);
      }
    }
    this.applyDraftValues({ ...candidate.key, [source]: candidate.label });
  }

  selection(action: 'prompt' | 'reference', source: string) {
    const { document, fn, table } = this.ctx;
    const field = fn.fields.find((field) => field.source === source && recordFieldVisible(field));
    const control = this.dialog().controls[source];
    if (!field || !control?.selectable || !control.enabled)
      fail('この項目から候補を選択できません: ' + source);
    if (action === 'prompt') {
      const call = promptCall(field.options);
      if (!call) fail('項目のプロンプト定義がありません: ' + source);
      const target = recordPromptFunction(document, call);
      return {
        functionId: target.id,
        allowNull: target.buttons.some((button) => button.action === 'NULL'),
        title: target.name,
        parameters: {
          ...promptParameters(call, (name) => this.scope[name]),
          RETURN_TO: fn.id,
        },
      };
    }
    const reference = table.references.find((ref) =>
      ref.fields.some((name) => (name.includes('.') ? name : table.id + '.' + name) === source),
    );
    if (!reference) fail('項目の参照定義がありません: ' + source);
    return {
      functionId: fn.id,
      referenceId: reference.id,
      title: document.tables.find((table) => table.id === reference.target)!.name + 'を選択',
      parameters: {},
    };
  }

  referencePage(referenceId: string, search: string, offset: number) {
    return referenceOptions(this.db, this.ctx.fn.id, referenceId, search, offset);
  }

  applySelection(action: 'prompt' | 'reference', source: string, returned: ScriptParameters) {
    const { document, fn, table } = this.ctx;
    const selection = this.selection(action, source);
    let mapped: RecordValues;
    if (action === 'prompt') {
      const call = promptCall(fn.fields.find((field) => field.source === source)!.options)!;
      mapped = promptResult(call, returned, document, recordPromptFunction(document, call));
    } else {
      const ref = table.references.find((ref) => ref.id === selection.referenceId)!;
      const target = document.tables.find((table) => table.id === ref.target)!;
      const keys = ref.targetFields.length ? ref.targetFields : primaryKey(target);
      mapped = Object.fromEntries(
        ref.fields.map((name, index) => [
          name.includes('.') ? name : table.id + '.' + name,
          returned[keys[index]!] == null ? null : String(returned[keys[index]!]),
        ]),
      );
      for (const field of referenceScopeFields(this.db, document, table, ref))
        mapped[(ref.alias || ref.target) + '.' + field.id] =
          returned[field.id] == null ? null : String(returned[field.id]);
    }
    const offered = this.dialog();
    for (const [name, value] of Object.entries(mapped)) {
      const resolved = sourceField(document, table, name);
      if (!resolved) fail('受け取る項目がありません: ' + name);
      if (!resolved.reference && value !== this.scope[name]) {
        if (
          this.mode === 'EDIT' &&
          [...primaryKey(table), ...functionKeyFields(fn, table)].includes(resolved.field.id)
        )
          fail('変更できないキー項目です: ' + name);
        // Returned values are server-observed. Hidden local fields can be explicit exchange
        // destinations, while visible disabled fields retain their protection.
        const control = offered.controls[name];
        const item = fn.fields.find((f) => f.source === name);
        // Direct-readonly KUBUN prompt text is not a rule/mode protection. Only
        // an otherwise selectable destination may accept its server-owned code.
        const codeTextExchange =
          !!item && recordInput(resolved.field, item).promptCodeText && control?.selectable;
        if (
          control &&
          (!control.enabled || (!control.editable && !codeTextExchange && item!.visible))
        )
          fail('変更できない項目です: ' + name);
      }
    }
    this.applyDraftValues(this.resolveRecordListAssignments(mapped));
  }

  private resolveRecordListAssignments(
    values: RecordValues,
    baseline: RecordValues = this.scope,
  ): RecordValues {
    const result = { ...values };
    const working = { ...baseline, ...values };
    const controls = this.dialog().controls;
    for (const item of this.ctx.fn.fields) {
      const source = item.source;
      if (!Object.hasOwn(values, source)) continue;
      const resolved = sourceField(this.ctx.document, this.ctx.table, source);
      if (!resolved || recordInput(resolved.field, item).kind !== 'list') continue;
      const value = values[source];
      if (value == null) continue;
      const label = driverPromptTrim(String(value));
      const candidate = recordListCandidates(
        this.db,
        this.ctx.document,
        this.ctx.table,
        this.ctx.fn,
        source,
        working,
        controls,
      ).find((candidate) => candidate.label === label);
      if (!candidate) {
        delete result[source];
        working[source] = baseline[source] ?? null;
        continue;
      }
      for (const [linkedSource, value] of Object.entries(candidate.key)) {
        const control = controls[linkedSource];
        const linked = sourceField(this.ctx.document, this.ctx.table, linkedSource);
        const linkedItem = this.ctx.fn.fields.find((field) => field.source === linkedSource);
        const visible =
          !!linkedItem && recordFieldVisible(linkedItem) && control?.visible !== false;
        const linkedQualifier = linkedSource.includes('.')
          ? linkedSource.slice(0, linkedSource.indexOf('.'))
          : this.ctx.table.id;
        const protectedKey =
          this.mode === 'EDIT' &&
          !!linked &&
          linkedQualifier === this.ctx.table.id &&
          [
            ...primaryKey(this.ctx.table),
            ...functionKeyFields(this.ctx.fn, this.ctx.table),
          ].includes(linked.field.id);
        if (
          value !== (baseline[linkedSource] ?? null) &&
          (protectedKey || control?.enabled === false || (visible && control?.editable === false))
        )
          fail('変更できない項目です: ' + linkedSource, linkedSource);
      }
      Object.assign(working, candidate.key, { [source]: candidate.label });
      Object.assign(result, candidate.key, { [source]: candidate.label });
    }
    return result;
  }

  async transition(action: 'edit' | 'copy') {
    if (!this.retainedRead(() => this.dialog().actions.includes(action)))
      fail('この単票では実行できない操作です。');
    this.mode = action === 'copy' ? 'COPY' : 'EDIT';
    if (action === 'edit')
      // XF200.doButtonActionSetEditMode initializes 21 before BU; later child maps still replace it.
      this.rules.mergeReturnMap({ RETURN_CODE: '21' });
    if (action === 'copy') {
      this.rules.mergeReturnMap({ RETURN_CODE: '11' });
      this.supplied.clear();
      this.rules.resetEditable(this.scope);
    }
    this.rules.clearErrors(this.scope);
    await this.initializeInput(action === 'edit', false, true);
    if (action === 'edit') this.normalizeRetainedValidationClose();
    if (action === 'copy') {
      // Source COPY runs BC on the source values, then resets generated fields.
      this.resetGeneratedInputs();
      this.rules.clearErrors(this.scope);
    }
  }

  async write(action: 'save' | 'check' | 'delete', confirmDelete?: () => Promise<boolean>) {
    if (!this.retainedRead(() => this.dialog().actions.includes(action)))
      fail('この単票では実行できない操作です。');
    const { table } = this.ctx;
    this.rules.clearErrors(this.scope);
    const operation = action === 'delete' ? 'delete' : this.mode === 'EDIT' ? 'update' : 'create';
    // Input protections were checked against the server's offered state. Rule-owned fields
    // remain in the retained scope and need not be forged back as browser edits.
    const listControls = this.dialog().controls;
    this.rules.setScriptedReferenceListContext(
      listControls,
      true,
      this.scriptedReferenceListStaticEditable,
    );
    const prepared = await runRuleStepsAsync(
      this.rules,
      prepareWriteSteps(
        this.db,
        this.rules,
        this.ctx,
        operation,
        {
          definitionRevision: this.ctx.revision,
          values: {},
          ...(operation !== 'create'
            ? { key: this.before!.key, revision: this.before!.revision }
            : {}),
        },
        this.scope,
        {},
        false,
        true,
        false,
        undefined,
        undefined,
        undefined,
        this.retained?.onFault,
        false,
        this.retained?.project,
      ),
    ).finally(() =>
      this.rules.setScriptedReferenceListContext(
        listControls,
        false,
        this.scriptedReferenceListStaticEditable,
      ),
    );
    this.scope = prepared.scope;
    if (this.closing && !this.retained) return null;
    const offered = this.retainedRead(() => this.dialog());
    if (operation !== 'delete')
      for (const field of table.fields) {
        const item = this.ctx.fn.fields.find((item) => item.source === table.id + '.' + field.id);
        if (!item) continue;
        const control = offered.controls[item.source];
        // XF200:1307–1312,3059–3133 checks editable, visible primary screen fields,
        // including VIRTUAL, after BC/BU. Screen checks share required-value semantics
        // but do not normalize SQL values or require a physical type adapter.
        // Code-text prompts remain selectable inputs.
        if (
          control?.visible &&
          control.enabled &&
          (control.editable || (control.selectable && recordInput(field, item).promptCodeText))
        )
          validateScreenFieldValue(field, prepared.values[field.id] ?? null);
        const error = recordScalarError(field, item, prepared.values[field.id] ?? null);
        if (error) fail(error, table.id + '.' + field.id);
      }
    if (operation !== 'delete')
      for (const field of table.fields.filter((field) => !field.virtual)) {
        const choice = offered.choices[table.id + '.' + field.id];
        const state = this.retainedRead(
          () => this.rules.states(this.scope)[table.id + '_' + field.id],
        );
        if (
          !state?.valueList?.length ||
          !choice ||
          this.textChoiceKeys.has(table.id + '.' + field.id)
        )
          continue;
        const value = normalizeNativeFieldValue(field, prepared.values[field.id] ?? null);
        if (
          !(field.nullable && (value === null || value === '')) &&
          !choice.items.some((item) => normalizeFieldValue(field, item.value) === value)
        )
          fail('候補から選択してください。', table.id + '.' + field.id);
      }
    if (operation === 'create')
      this.retainedRead(() => this.checkSelectedInsertKeys(prepared.values));
    // checkFieldValueErrors closes the form once BC/BU has finished, but its
    // caller still goes on to the generated statement and AC/AU (XF200:1307–1317).
    if (operation !== 'delete') this.normalizeRetainedValidationClose();
    if (action === 'check') return null;
    // BD/reference validation precedes confirmation; no caller can bypass this in a retained invocation.
    if (action === 'delete' && (!confirmDelete || !(await confirmDelete()))) return null;
    await runRuleStepsAsync(
      this.rules,
      persistWriteSteps(
        this.db,
        this.rules,
        this.ctx.document,
        prepared,
        this.retained ? 'unchecked' : 'checked',
        undefined,
        undefined,
        operation === 'create'
          ? {
              assignGenerated: (generated) => {
                const sources = this.choiceSources;
                const choices = Object.entries(generated).filter(([id]) =>
                  sources.has(table.id + '.' + id),
                );
                if (!choices.length) return generated;
                const selected = this.rules.applyInsertKeyChoices(
                  this.scope,
                  Object.fromEntries(choices.map(([id, value]) => [table.id + '.' + id, value])),
                  'assignment',
                );
                // Both the write and the return map observe the same setter.
                return {
                  ...generated,
                  ...Object.fromEntries(
                    choices.flatMap(([id]) => {
                      const source = table.id + '.' + id;
                      return Object.hasOwn(selected, source) ? [[id, selected[source]!]] : [];
                    }),
                  ),
                };
              },
              publish: (values) => {
                // XF200.java:1597–1611: AC can replace/remove the published keys.
                const published = this.functionKeys(values);
                this.rules.mergeReturnMap(published.values, published.roots);
              },
            }
          : undefined,
        this.retained?.onStatementRejected,
      ),
    );
    // UPDATE/DELETE close the existing Map; their physical SQL keys do not
    // replace caller-supplied values (or their types). INSERT published its
    // own keys before AC, so the ending code is the only owned edit here.
    return { RETURN_CODE: operation === 'create' ? '10' : operation === 'update' ? '20' : '30' };
  }

  private checkSelectedInsertKeys(values: RecordValues) {
    const { table, fn, document } = this.ctx;
    const keys = functionKeyFields(fn, table);
    const sources = this.choiceSources;
    if (!keys.some((id) => sources.has(table.id + '.' + id))) return;
    // XF200:1403–1405,4196–4223 tests function KeyFields *before* generation.
    // The separate physical PK/SK checks still enforce SQLite's constraints.
    if (
      table.fields.some((field) => autoNumberId(field) || recordAutoDetailField(table) === field.id)
    )
      return;
    if (keys.some((id) => table.fields.find((field) => field.id === id)?.virtual)) return;
    const pk = primaryKey(table);
    if (keys.length === pk.length && keys.every((id) => pk.includes(id))) return;
    const duplicateValues = { ...values };
    const selectedCodes = this.rules.insertKeyChoiceCodes(this.scope);
    for (const id of keys) {
      const source = table.id + '.' + id;
      if (this.insertChoiceFields.has(source) && selectedCodes[source] === '') {
        const field = table.fields.find((field) => field.id === id);
        duplicateValues[id] =
          field &&
          [
            'INTEGER',
            'SMALLINT',
            'BIGINT',
            'DECIMAL',
            'NUMERIC',
            'REAL',
            'FLOAT',
            'DOUBLE',
            'DOUBLE PRECISION',
          ].includes(field.type)
            ? '0'
            : '';
      }
    }
    validateUniqueKeys(
      this.db,
      document,
      { ...table, keys: [{ type: 'PK', fields: keys }] },
      duplicateValues,
    );
  }

  private functionKeys(written: RecordValues): {
    values: ScriptParameters;
    roots?: MapTransfer['returned'];
  } {
    const values: ScriptParameters = Object.create(null);
    const roots: MapTransferRoots = Object.create(null);
    const components = this.keyComponents('INSERT');
    const nativeSources = components
      .filter(({ field }) => ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB'].includes(field.type))
      .map(({ field }) => this.ctx.table.id + '.' + field.id);
    const componentReturns = this.rules.insertKeyComponentReturnValues(this.scope, nativeSources);
    for (const { field, internal, numeric } of components) {
      const id = field.id;
      const source = this.ctx.table.id + '.' + id;
      if (nativeSources.includes(source)) {
        values[id] = Object.hasOwn(componentReturns.values, source)
          ? (componentReturns.values[source] ?? null)
          : (written[id] ?? null);
        if (Object.hasOwn(componentReturns.roots, source))
          roots[id] = componentReturns.roots[source];
        continue;
      }
      if (
        field.type === 'CLOB' ||
        ['CHAR FOR BIT DATA', 'VARCHAR FOR BIT DATA', 'LONG VARCHAR FOR BIT DATA'].includes(
          field.type,
        )
      ) {
        values[id] = written[id] ?? '';
        continue;
      }
      if (internal === undefined) {
        // No native component value could be derived. Preserve the pre-U4
        // return carrier, without broadening what the write validates (U7).
        const raw = written[id] ?? null;
        values[id] = raw !== null && field.type === 'CHAR' ? unpadChar(raw) : raw;
        continue;
      }
      // XF200_Field.getValue() parses the component's internal text, not the
      // SQL parameter. Only NumberFormatException substitutes zero.
      const text = internal ?? '';
      if (numeric === 'INTEGER') {
        // Long.parseLong calls Character.digit(char, 10). Reuse the Java 8
        // BMP digit table also used by Integer.parseInt; do not trim the text.
        const digits = sqlTemporalDigits(text);
        const exact = /^[-+]?\d+$/.test(digits) ? BigInt(digits) : 0n;
        const valid = exact >= -9223372036854775808n && exact <= 9223372036854775807n;
        const number = Number(exact); // Java Long has no signed zero.
        values[id] = !valid
          ? 0
          : Number.isSafeInteger(number)
            ? number
            : { $xteaLong: String(exact) };
      } else if (numeric === 'FLOAT') {
        let number: number;
        try {
          number = javaNumericInput.parseDouble(text);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          number = 0;
        }
        values[id] = number;
        const root = numberTransferRoot(number);
        if (root) roots[id] = root;
      } else values[id] = text;
    }
    return Object.keys(roots).length ? { values, roots: { t: 'props', v: roots } } : { values };
  }

  afterInsert() {
    if (this.mode !== 'ADD' && this.mode !== 'COPY') return undefined;
    const { fn } = this.ctx;
    return {
      functionId: fn.attributes.FunctionAfterInsert || '',
      continueAdd: fn.attributes.ContinueAdd === 'T',
    };
  }

  afterInsertParameters(): RecordValues {
    // XF200.java:1638–1653 reads the active fields after AC, not the inserted
    // row or the return Map. Preflight before the Web's automatic checkpoint.
    return Object.fromEntries(
      this.keyComponents('FunctionAfterInsert').map(({ field, internal }) => [
        field.id,
        internal ?? null,
      ]),
    );
  }

  private nativeDateComponentValue(text: string, virtual = false): string {
    const integer = (part: string) => (/^[-+]?\d+$/.test(part) ? Number(part) : Number.NaN);
    let year = Number.NaN;
    let month = Number.NaN;
    let day = Number.NaN;
    let slashDate = false;
    const hyphen = text.indexOf('-');
    if (hyphen > 0) {
      const second = text.indexOf('-', hyphen + 1);
      if (second < 0 || second + 1 >= text.length) return '';
      year = integer(text.slice(0, hyphen));
      month = integer(text.slice(hyphen + 1, second)) - 1;
      day = integer(text.slice(second + 1, second + 3));
    } else {
      const slash = text.indexOf('/');
      if (slash > 0) {
        slashDate = true;
        const second = text.indexOf('/', slash + 1);
        if (second < 0 || second + 1 >= text.length) return '';
        year = integer(text.slice(0, slash));
        month = integer(text.slice(slash + 1, second)) - 1;
        day = integer(text.slice(second + 1, second + 3));
      } else if (text.length === 8) {
        year = integer(text.slice(0, 4));
        month = integer(text.slice(4, 6)) - 1;
        day = integer(text.slice(6, 8));
      }
    }
    if (
      ![year, month, day].every(Number.isSafeInteger) ||
      year <= 0 ||
      month < 0 ||
      (day <= 0 && !(virtual && slashDate))
    )
      return '';
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month, day);
    if (Number.isNaN(date.getTime())) return '';
    return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
  }

  private nativeYearMonthComponentValue(value: string): string {
    const text = driverPromptTrim(value);
    if (text.length !== 6 || !/^(?:0[1-9]|1[0-2])$/.test(text.slice(4))) return '';
    const yearText = sqlTemporalDigits(text.slice(0, 4));
    if (!/^[-+]?\d+$/.test(yearText)) return '';
    const year = BigInt(yearText);
    if (year < -2147483648n || year > 2147483647n) return '';
    return ('000' + String(Number(year)) + text.slice(4)).slice(-6);
  }

  private keyComponents(purpose: 'INSERT' | 'FunctionAfterInsert') {
    const { document, fn, table } = this.ctx;
    const insert = purpose === 'INSERT';
    const states = this.rules.states(this.scope);
    const choiceCodes = this.choiceSources.size ? this.rules.insertKeyChoiceCodes(this.scope) : {};
    return functionKeyFields(fn, table).map((id) => {
      const field = table.fields.find((f) => f.id === id)!;
      const source = table.id + '.' + id;
      const item = fn.fields.find((f) => f.source === source);
      const kind = item ? recordInput(field, item).kind : 'text';
      const typeOptions = field.attributes.TypeOptions ?? '';
      const options = optionTokens(typeOptions);
      const state = states[source.replace('.', '_')];
      const raw = this.scope[source] ?? null;
      const text = raw ?? '';
      const trimmed = driverPromptTrim(text);
      const integer = ['SMALLINT', 'INTEGER', 'BIGINT'].includes(field.type);
      const float = ['DECIMAL', 'NUMERIC', 'REAL', 'FLOAT', 'DOUBLE', 'DOUBLE PRECISION'].includes(
        field.type,
      );
      const numeric = integer ? 'INTEGER' : float ? 'FLOAT' : undefined;
      const unavailable = (reason: string): undefined => {
        // U4 must not make a previously writable record unwriteable just
        // because publication cannot recover one of its component values.
        if (insert) return undefined;
        throw terminalHostError(
          new StorageError(`XF200 ${purpose}: ${source}: ${reason} (D16(a))`, 422, source),
        );
      };
      let internal: string | null | undefined;
      const code = choiceCodes[source];
      if (['BINARY', 'VARBINARY', 'BLOB', 'CLOB'].includes(field.type))
        internal = insert ? undefined : null;
      else if (field.type === 'BYTEA' || kind === 'base64' || kind === 'binary')
        internal = unavailable('unsupported binary key component');
      else if (code != null) internal = code;
      else if (kind === 'list') internal = unavailable('native list selection is not retained');
      else if (state?.valueList != null) {
        if (!insert) internal = unavailable('dynamic editor state is not retained');
        else if (float) {
          const value = String(state.value ?? '');
          if (!value) internal = '';
          else {
            let input: number;
            try {
              input = javaNumericInput.parseDouble(value);
            } catch (error) {
              if (!(error instanceof SyntaxError)) throw error;
              input = 0;
            }
            internal = !Number.isFinite(input)
              ? undefined
              : field.scale < 0 || field.scale > 9
                ? ''
                : (state.valueListBackingText ?? '');
          }
        } else internal = String(state.value ?? '');
      } else if (kind === 'choice') {
        // Keep the pre-U4 successor path when no exact selection survives.
        // This path reads post-AC values; it is not the INSERT fallback.
        if (!insert) {
          const choices = fieldChoices(this.db, document, field);
          const value =
            numeric && text
              ? javaNumericInput.numberText(integer ? BigInt(text) : Number(text))
              : trimmed;
          internal =
            choices?.items.find((choice) => choice.value === value)?.value ??
            unavailable('native choice selection is not retained');
        }
      } else if (kind === 'date') {
        if (insert) {
          internal = this.nativeDateComponentValue(
            state ? String(state.value ?? '') : text,
            field.virtual,
          );
        } else {
          const civil = /^(\d{4})([-/]?)(\d{2})\2(\d{2})$/.exec(text);
          internal = !text
            ? null
            : civil
              ? `${civil[1]}-${civil[3]}-${civil[4]}`
              : unavailable('unsupported calendar date');
          if (internal && !isSqlDate(internal)) internal = unavailable('unsupported calendar date');
        }
      } else if (kind === 'ymonth') {
        if (insert) {
          internal = this.nativeYearMonthComponentValue(state ? String(state.value ?? '') : text);
        } else
          internal = numeric
            ? unavailable('year-month component requires text input')
            : /^\d{4}(?:0[1-9]|1[0-2])$/.test(trimmed)
              ? trimmed
              : '';
      } else if (kind === 'mseq') {
        const value = state ? String(state.value ?? '') : text;
        const digits = sqlTemporalDigits(value);
        const parsed = /^[-+]?\d+$/.test(digits) ? BigInt(digits) : 0n;
        const index = parsed < -2147483648n || parsed > 2147483647n ? 0 : Number(parsed);
        if (raw === null && !numeric) internal = unavailable('unsupported null month sequence');
        else if (index < 0 || index > 12) {
          if (insert)
            throw new StorageError('MSEQ component selection index is out of range.', 422, source);
          internal = unavailable('month sequence outside 0–12');
        } else internal = String(index);
      } else if (kind === 'fyear')
        internal = unavailable('native fiscal-year selection is not retained');
      else if (kind === 'boolean' && optionArgument(typeOptions, 'BOOLEAN'))
        // XFCheckBox's action keeps the selected code verbatim, even if it
        // parses as NaN/Infinity or fails Long/Double parsing altogether.
        internal = insert || !float || !text ? text : javaNumericInput.numberText(Number(text));
      else if (kind === 'textarea' && field.type !== 'LONGVARCHAR') internal = text;
      else if (kind === 'prompt') {
        if (optionArgument(typeOptions, 'KUBUN'))
          internal =
            state?.promptCode == null
              ? unavailable('native prompt code is not retained')
              : String(state.promptCode);
        else if (options.includes('DIAL') || options.includes('ZIPNO'))
          internal = javaNumericInput.getStringNumber(text);
        else if (numeric && text)
          internal = javaNumericInput.getStringNumber(integer ? text : Number(text));
        else internal = text;
      } else if (kind === 'image' || kind === 'url') internal = trimmed;
      else {
        const autoDetail = !!item && recordAutoDetailField(table) === id;
        const type = autoDetail
          ? 'STRING'
          : integer
            ? 'INTEGER'
            : float
              ? 'FLOAT'
              : field.type.startsWith('TIMESTAMP') || field.type === 'DATETIME'
                ? 'DATETIME'
                : field.type.startsWith('TIME')
                  ? 'TIME'
                  : field.type === 'DATE'
                    ? 'DATE'
                    : ['CHAR', 'VARCHAR', 'LONGVARCHAR', 'LONG VARCHAR', 'TEXT'].includes(
                          field.type,
                        ) ||
                        (!insert && field.type === 'BOOLEAN')
                      ? 'STRING'
                      : insert
                        ? 'STRING'
                        : undefined;
        try {
          if (!type) internal = unavailable('unsupported key component');
          else if (insert && type === 'FLOAT' && (field.scale < 0 || field.scale > 9)) {
            // XFUtility:302–355 has no DecimalFormat at these scales; the
            // component text has no digits and the public getter yields zero.
            internal = '';
          } else if (
            insert &&
            type === 'INTEGER' &&
            !options.some((option) => ['HH_MM', 'NO_EDIT', 'ZIPNO'].includes(option))
          ) {
            // Ordinary retained integer text needs only the internal getter's
            // filter: grouping, padding and percent decoration do not change it.
            // Reapplying the setter would try to parse |Long.MIN_VALUE| as a Long.
            internal = text === '*AUTO' ? text : javaNumericInput.getStringNumber(text) || '0';
          } else {
            // BC numeric edits have already passed through the editable assignment.
            // FLOAT hands a Java Double to XFTextField.setValue, not raw SQL text.
            const input = type === 'FLOAT' && text ? javaNumericInput.parseDouble(text) : text;
            if (insert && typeof input === 'number' && !Number.isFinite(input))
              internal = undefined;
            else
              internal = nativeTextFieldInternalValue(type === 'DATE' && !insert ? raw : input, {
                type,
                size: field.size,
                scale: field.scale,
                options: autoDetail ? [] : options,
              });
          }
        } catch (error) {
          if (isTerminalHostError(error)) throw error;
          internal = unavailable(error instanceof Error ? error.message : String(error));
        }
      }
      return { field, internal, numeric };
    });
  }

  private resetGeneratedInputs() {
    const { table } = this.ctx;
    const combos: RecordValues = {};
    for (const field of table.fields) {
      if (!autoNumberId(field) && recordAutoDetailField(table) !== field.id) continue;
      const source = table.id + '.' + field.id;
      if (this.insertChoiceFields.has(source)) combos[source] = '*AUTO';
      else this.scope[source] = null;
    }
    this.rules.applyInsertKeyChoices(this.scope, combos, 'assignment');
  }

  continueAdding() {
    // Keep the inputs and live return Map; only generated numbers are reset.
    this.resetGeneratedInputs();
    return this.ctx.fn.attributes.InitialMsg || '登録しました。次の内容を入力してください。';
  }

  promptReturnTo(target: string) {
    this.rules.routeReturnTo(target);
    return target !== this.ctx.fn.id;
  }

  // XF200.closeFunction changes only code 00 in EDIT/ADD; cancelWithMessage is
  // a different operation and deliberately overwrites the code (including DISPLAY).
  closed() {
    const returned = this.rules.returnMap();
    if (returned.RETURN_CODE === '00') returned.RETURN_CODE = this.passiveCloseCode();
    return returned;
  }

  passiveCloseCode() {
    return this.mode === 'EDIT' ? '21' : this.mode === 'DISPLAY' ? '00' : '11';
  }

  private normalizeRetainedValidationClose() {
    if (!this.retained || !this.closing) return;
    const code = this.passiveCloseCode();
    if (code !== '00') this.retainedRead(() => this.rules.normalizeRecordCloseCode(code));
  }

  cancelled() {
    // Closing the window/EXIT is not cancelWithMessage: DISPLAY keeps 00 and a child's
    // non-00 return code survives (XF200.closeFunction:896).
    return this.closed();
  }
  close() {
    this.rules.close();
  }
}
function readValues(...args: Parameters<typeof readValueSteps>): RecordValues {
  return runRuleSteps(args[1], readValueSteps(...args));
}
function* readValueSteps(
  db: DatabaseSync | undefined,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  fn: ReturnType<typeof context>['fn'],
  input: RecordValues,
  ambient?: RecordValues,
  scope?: RecordValues,
  readEvents = 'AR',
  selectedAt?: (scope: RecordValues, alias?: string) => boolean,
): RuleSteps<RecordValues> {
  const phases = [
    '',
    ...ruleReferencePhases(table),
    ...(['XF300', 'XF310'].includes(fn.type) && fn.table === table.id ? ['AS()'] : []),
  ];
  const unsupported = unsupportedRulePhase([...table.scripts, ...fn.scripts], readEvents, phases);
  if (unsupported !== undefined) fail('読取ルールの実行段階は未対応です: ' + unsupported);
  return yield* referenceSteps(
    db,
    rules,
    document,
    table,
    input,
    fn,
    ambient,
    readEvents,
    input,
    undefined,
    scope,
    undefined,
    false,
    fn.type !== 'XF200' && !(fn.type === 'XF310' && readEvents === 'AR,BU'),
    selectedAt,
  );
}
/** XF290:634–706. Uses the caller's connection and the same retained field VM;
 * unlike screen reads there is no legacy terminal AR/empty extension. */
export async function readReportRecord(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  fn: ModelFunction,
  definition: ReportDefinition,
  parameters: ScriptParameters,
  scope: RecordValues,
  nativeCatch?: (
    stage: 'primary' | 'reference',
    error: RuleScriptError | ReportStatementReadError,
  ) => void,
): Promise<RecordValues | undefined> {
  context(db, fn.id);
  const table = reportReadTable(document, fn, definition);
  assertRuntimeReadFields(
    db,
    document,
    table,
    table.fields.map((field) => field.id),
  );
  const keys = definition.keys;
  const scalar = (value: unknown): string | null => {
    if (value == null) return null;
    if (!isLongTransfer(value) && !['string', 'number', 'boolean'].includes(typeof value))
      fail('PDFのフィールド引数はスカラーで指定してください。');
    return isLongTransfer(value)
      ? value.$xteaLong
      : typeof value === 'number'
        ? String(value).replace('e', 'E')
        : String(value);
  };
  // Qualified presence wins, even for an explicit null; never select another row
  // by silently falling back to an unqualified caller key.
  const parameter = (qualified: string, id: string) =>
    Object.hasOwn(parameters, qualified) ? parameters[qualified] : parameters[id];
  const initialValue = (field: ModelTable['fields'][number], alias: string) => {
    const value = parameter(alias + '.' + field.id, field.id);
    return value === undefined &&
      [
        'INTEGER',
        'SMALLINT',
        'BIGINT',
        'DECIMAL',
        'NUMERIC',
        'REAL',
        'FLOAT',
        'DOUBLE',
        'DOUBLE PRECISION',
      ].includes(field.type)
      ? '0'
      : scalar(value);
  };
  const input = Object.fromEntries(
    table.fields.map((field) => [field.id, initialValue(field, table.id)]),
  );
  for (const ref of table.references) {
    const alias = ref.alias || ref.target;
    for (const field of referenceScopeFields(db, document, table, ref).filter(
      (field) => fn.type !== 'XF390' || ref.displayFields.includes(field.id),
    ))
      scope[alias + '.' + field.id] = initialValue(field, alias);
  }
  // Native fetchTableRecord applies caller parameters with setValue before BR.
  // Reuse the guest setter (including formatted numerics), not physical-read rules.
  rules.initialize(table, input, scope);
  rules.applyFilterReflection(scope, {
    ...scope,
    ...Object.fromEntries(Object.entries(input).map(([id, value]) => [table.id + '.' + id, value])),
  });
  const initial = Object.fromEntries(
    table.fields.map((field) => [field.id, scope[table.id + '.' + field.id] ?? null]),
  );
  let prepared: RecordValues;
  try {
    prepared = await rules.evaluateAsync(table, fn, initial, 'BR', '', undefined, scope);
  } catch (error) {
    if (!nativeCatch || !isOrdinaryScriptFault(error)) throw error;
    nativeCatch('primary', error);
    // fetchTableRecord returns directly to execute. It did not reach fetch,
    // references or byte-field setup; the initialized/assigned cells survive.
    rules.collectAfterScriptError(table, initial, scope);
    return scope;
  }
  // XF290:1795–1834 selects using getInternalValue after BR. Keep the
  // normalized SQL key separate from prepared raw field/virtual values.
  const internal = rules.reportValues(
    scope,
    keys.map((id) => table.id + '.' + id),
  );
  const key = Object.fromEntries(keys.map((id) => [id, internal[table.id + '.' + id] ?? null]));
  if (
    keys.some((id) =>
      missingReferenceValue(
        table.fields.find((field) => field.id === id)!,
        key[id],
      ),
    )
  )
    fail('PDFの処理キーを入力してください。');
  let row: ReturnType<typeof rawRecord> | undefined;
  try {
    // Bypass editable-record CHAR trimEnd: XF290 uses Java ASCII trim, not
    // JavaScript's Unicode whitespace removal, and DATE NULL leaves its component.
    row = nativeCatch
      ? rules.listReadView(db, (view) => {
          try {
            return rawRecord(view, document, table, key, fn, keys, undefined, true);
          } catch (error) {
            if (error instanceof RecordReadMiss) return undefined;
            throw error;
          }
        })
      : rawRecord(db, document, table, key, fn, keys);
  } catch (error) {
    // A missing row, unlike a failed statement, is the ordinary 01 exit.
    if (nativeCatch && error instanceof ReportStatementReadError) {
      nativeCatch('primary', error);
      return scope;
    }
    if (!nativeCatch && error instanceof StorageError && error.status === 404) return undefined;
    throw error;
  }
  if (!row) return undefined;
  const values = Object.fromEntries(
    table.fields.map((field) => [
      field.id,
      field.virtual ? (prepared[field.id] ?? null) : reportReadValue(field, wire(row[field.id])),
    ]),
  );
  const unsupported = unsupportedRulePhase(
    [...table.scripts, ...fn.scripts],
    'AR',
    ruleReferencePhases(document.tables.find((item) => item.id === fn.table)!),
  );
  if (unsupported !== undefined) fail('PDF読取ルールの実行段階は未対応です: ' + unsupported);
  try {
    await runRuleStepsAsync(
      rules,
      referenceSteps(
        db,
        rules,
        document,
        table,
        values,
        fn,
        scope,
        'AR',
        values,
        undefined,
        scope,
        undefined,
        false,
        true,
        undefined,
        [],
        false,
        undefined,
        [],
        false,
        false,
        undefined,
        !!nativeCatch,
      ),
    );
  } catch (error) {
    if (
      !nativeCatch ||
      !(isOrdinaryScriptFault(error) || error instanceof ReportStatementReadError)
    )
      throw error;
    nativeCatch('reference', error);
    rules.collectAfterScriptError(table, values, scope);
    // A caught reference fault exits that helper, not the outer header fetch.
    rules.setupByteaTypes(scope);
  }
  return scope;
}
/** XF390:1051–1056 catches a rule exception around the whole table. A local
 * catch never returns the buffered prefix as an apparently complete table. */
export async function readBorrowedReportBlock(
  args: Parameters<typeof readHeaderDetailReportBlock>,
  onFault: (error: RuleScriptError) => void,
): Promise<{ kind: 'table'; records: AppRecord[] } | { kind: 'caught' }> {
  try {
    return { kind: 'table', records: await readHeaderDetailReportBlock(...args) };
  } catch (error) {
    if (!isOrdinaryScriptFault(error)) throw error;
    onFault(error);
    return { kind: 'caught' };
  }
}

/** XF390:818–1018: each block owns a retained column scope; BR runs per source row,
 * then AR/reference phases, then reference/virtual ordering. No terminal empty AR. */
export async function readHeaderDetailReportBlock(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  fn: ModelFunction,
  block: HeaderDetailReportBlock,
  headerValues: RecordValues,
) {
  const { detail } = block;
  const scoped = {
    ...detailFunction(fn, detail),
    details: [],
    attributes: {
      ...detail.attributes,
      // XF390:2764–2771 defaults to Detail KeyFields, not table PK. Supply the
      // validated block order locally; do not change other query owners' defaults.
      OrderBy: block.order
        .map((order) => order.source + (order.descending ? '(D)' : '(A)'))
        .join(';'),
    },
  };
  const dependencies = [...block.columns.map((c) => c.source), ...block.order.map((o) => o.source)];
  const definition: ReportDefinition = {
    page: [595, 842],
    margins: [0, 0, 0, 0],
    pageNumbers: false,
    keys: block.keyFields,
    phrases: [
      {
        id: 'dependencies',
        block: 'PARAGRAPH',
        fontSize: 12,
        fontId: '',
        style: 'NORMAL',
        alignment: 'LEFT',
        left: 0,
        right: 0,
        spacingAfter: 0,
        tokens: dependencies.map((source) => ({ kind: 'DataSource', args: [source], raw: source })),
      },
    ],
  };
  const table = reportReadTable(document, { ...scoped, details: [] }, definition);
  assertRuntimeReadFields(
    db,
    document,
    table,
    table.fields.map((field) => field.id),
  );
  const unsupported = unsupportedRulePhase(
    [...table.scripts, ...scoped.scripts],
    'AR',
    // Inactive references are valid targets, not unsupported phases. Dispatch
    // uses the projected active references, but validation uses the definition
    // (as the report header does), including on an empty detail block.
    ruleReferencePhases(block.table),
  );
  if (unsupported !== undefined) fail('PDF明細読取ルールの実行段階は未対応です: ' + unsupported);
  for (const ref of table.references) {
    const target = document.tables.find((t) => t.id === ref.target)!;
    compileReferencePredicate(db, target, ref, document);
  }
  const condition = {
    sql: block.headerFields.map((_, i) => quote(block.keyFields[i]!) + ' = ?').join(' AND '),
    params: block.headerFields.map((id, i) =>
      boundValue(block.table, block.keyFields[i]!, headerValues[fn.table + '.' + id] ?? null),
    ),
  };
  const query = compileQuery(db, document, block.table, scoped, {}, condition);
  const statement = db.prepare(
    'SELECT ' +
      runtimeReadProjection(db, document, block.table) +
      ' FROM ' +
      query.from +
      query.where +
      ' ORDER BY ' +
      query.ordering +
      ' LIMIT 10001',
  );
  statement.setReadBigInts(true);
  const rows = statement.all(...query.params);
  if (rows.length > 10000) fail('PDF明細は各表10000行以内です。省略せず処理を中止しました。');
  const scope: RecordValues = {};
  rules.setReportDetailScope(scope, block.keyFields, [
    ...table.fields.map((field) => table.id + '.' + field.id),
    ...table.references.flatMap((ref) =>
      ref.displayFields.map((id) => (ref.alias || ref.target) + '.' + id),
    ),
  ]);
  const records: AppRecord[] = [];
  const buffers = new Map<AppRecord, RecordValues>();
  for (const row of rows) {
    for (const source of Object.keys(scope)) delete scope[source];
    Object.assign(scope, headerValues);
    const empty = Object.fromEntries(
      table.fields.map((f) => [
        f.id,
        [
          'INTEGER',
          'SMALLINT',
          'BIGINT',
          'DECIMAL',
          'NUMERIC',
          'REAL',
          'FLOAT',
          'DOUBLE',
          'DOUBLE PRECISION',
        ].includes(f.type)
          ? '0'
          : f.type === 'CLOB'
            ? null
            : '',
      ]),
    );
    // Native initializes every column (including reference/virtual columns) before
    // each row's BR. Local aliases shadow copied header aliases from the outset.
    for (const ref of table.references) {
      const target = document.tables.find((t) => t.id === ref.target)!;
      for (const field of target.fields.filter((field) => ref.displayFields.includes(field.id)))
        scope[(ref.alias || ref.target) + '.' + field.id] =
          field.type === 'CLOB' ? null : reportDetailReadValue(field, '');
    }
    rules.initialize(table, empty, scope);
    rules.initializeReportDetailColumns(scope);
    const prepared = await rules.evaluateAsync(table, scoped, empty, 'BR', '', undefined, scope);
    const values = Object.fromEntries(
      table.fields.map((field) => [
        field.id,
        field.virtual
          ? (prepared[field.id] ?? null)
          : reportDetailReadValue(field, wire(row[field.id])),
      ]),
    );
    await runRuleStepsAsync(
      rules,
      referenceSteps(
        db,
        rules,
        document,
        table,
        values,
        scoped,
        scope,
        'AR',
        values,
        undefined,
        scope,
        undefined,
        false,
        true,
        undefined,
        [],
        false,
      ),
    );
    const snapshot = rules.reportValues(scope);
    // XF390:168–177 detail bindings include header fields; detail-local aliases win.
    for (const source of rules.sharedHeaderSources(scope))
      if (Object.hasOwn(headerValues, source) && Object.hasOwn(snapshot, source))
        headerValues[source] = snapshot[source]!;
    const record: AppRecord = {
      key: Object.fromEntries(block.keyFields.map((id) => [id, wire(row[id])])),
      values: { ...snapshot },
      revision: '0',
      fieldStates: offeredStates(rules, scope),
    };
    if (query.evaluated)
      buffers.set(
        record,
        rules.reportColumnBuffer(
          scope,
          block.columns.map((column) => column.source),
        ),
      );
    records.push(record);
  }
  const ordered = query.evaluated
    ? selectEvaluated(records, { ...query.evaluated, where: '', params: [] }, 0, -1).records
    : records;
  if (query.evaluated) {
    // XF390:969–1010 replays EVERY visible buffered column through its setter
    // before external formatting/totals, not just the final retained row. Keep
    // raw DB/ordering snapshots separate from the native string buffer. Hidden
    // order/key columns retain the last physical read; held visible objects end
    // at the last output row, including Double exponent normalization/rounding.
    for (const record of ordered) {
      rules.applyFilterReflection(scope, buffers.get(record)!);
      Object.assign(
        record.values,
        rules.reportValues(
          scope,
          block.columns.map((column) => column.source),
        ),
      );
    }
  }
  return ordered;
}
const NO_HEADER_ROW = Symbol('generated header lookup did not return a row');
type HeaderLoadArgs = [
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  key: RecordValues,
  readEvents?: string,
  scope?: RecordValues,
];
function loadHeader(...args: HeaderLoadArgs): AppRecord {
  return runRuleSteps(args[1], loadHeaderSteps(...args));
}
function headerReadKeys(fn: ModelFunction, table: ModelTable, key: RecordValues) {
  const keys = fn.headerKeys.length ? fn.headerKeys : primaryKey(table);
  if (Object.keys(key).length !== keys.length || keys.some((field) => key[field] == null))
    fail('見出しのキーを入力してください。');
  return keys;
}

type NativeHeaderLoad = Pick<NativeAggregateLoad, 'isClosing'> & {
  isClosed?: () => boolean;
  onFetchedFault?: (error: RuleScriptError) => void;
};
function loadHeaderSteps(...args: HeaderLoadArgs): RuleSteps<AppRecord>;
function loadHeaderSteps(
  ...args: [...Required<HeaderLoadArgs>, native: NativeHeaderLoad | undefined]
): RuleSteps<AppRecord | typeof NO_HEADER_ROW>;
function* loadHeaderSteps(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  key: RecordValues,
  readEvents = 'AR',
  scope: RecordValues = {},
  native?: NativeHeaderLoad,
): RuleSteps<AppRecord | typeof NO_HEADER_ROW> {
  const keys = headerReadKeys(fn, table, key);
  const prepared = yield [
    table,
    fn,
    key,
    'BR',
    '',
    undefined,
    scope,
    undefined,
    !(fn.type === 'XF310' && readEvents === 'AR,BU'),
  ];
  const fixed = compileFixedWhere(
    db,
    table,
    functionFixedWhere(fn),
    FIXED_WHERE_ALIAS,
    undefined,
    document,
  );
  const projection = runtimeReadProjection(db, document, table);
  const from = referenceTable(db, document, table);
  const rows = generatedRelationRead(
    rules,
    table,
    table.attributes.DB ? '' : physicalTable(db, document.id, table.id),
    () => {
      const statement = db.prepare(
        'SELECT ' +
          projection +
          ' FROM ' +
          from +
          ' AS ' +
          quote(FIXED_WHERE_ALIAS) +
          ' WHERE ' +
          keys.map((field) => quote(field) + ' = ?').join(' AND ') +
          (fixed.sql ? ' AND (' + fixed.sql + ')' : '') +
          ' LIMIT 2',
      );
      statement.setReadBigInts(true);
      return statement.all(
        ...keys.map((field) =>
          boundValue(
            table,
            field,
            fn.type === 'XF300'
              ? headerKeySqlValue(
                  table.fields.find((item) => item.id === field)!,
                  prepared[field] ?? null,
                )
              : (prepared[field] ?? null),
          ),
        ),
        ...fixed.params,
      );
    },
  );
  if (!rows?.length) {
    if (native) return NO_HEADER_ROW;
    throw new StorageError('見出しレコードが見つかりません。', 404);
  }
  if (rows.length > 1) fail('見出しキーでレコードを一意に選択できません。');
  const item = record(db, document, table, rows[0]!);
  for (const field of table.fields.filter((field) => field.virtual))
    item.values[field.id] = prepared[field.id] ?? null;
  let values: RecordValues;
  try {
    values = yield* readValueSteps(
      db,
      rules,
      document,
      table,
      fn,
      item.values,
      undefined,
      scope,
      readEvents,
    );
  } catch (error) {
    if (!native?.onFetchedFault || !isOrdinaryScriptFault(error)) throw error;
    // XF300's header helper returns after its catch, not the enclosing tab
    // reader. Keep the actual fetched/assigned header values across rewind.
    native.onFetchedFault(error);
    rules.collectAfterScriptError(table, item.values, scope);
    return { ...item, values: scope };
  }
  if (native?.isClosing() || native?.isClosed?.()) return { ...item, values };
  const displayValues = rules.binaryDisplayValues(scope);
  return {
    ...item,
    values,
    ...(Object.keys(displayValues).length ? { displayValues } : {}),
    fieldStates: offeredStates(rules, scope),
    fieldChoices: screenChoices(db, document, table, fn),
  };
}
function detailContext(db: DatabaseSync, functionId: string, detailId: string) {
  const active = context(db, functionId);
  if (!['XF300', 'XF310'].includes(active.fn.type)) fail('見出し・明細機能ではありません。');
  const detail = active.fn.details.find((item) => item.id === detailId);
  const table = active.document.tables.find((item) => item.id === detail?.table);
  if (!table || !detail) throw new StorageError('明細の定義が見つかりません。', 404);
  if (
    [...detail.columns, ...detail.filters].some(
      (field) => !sourceField(active.document, table, field.source),
    )
  )
    fail('明細の表示項目を確認してください。');
  for (const item of [...detail.columns, ...detail.filters]) {
    const resolved = sourceField(active.document, table, item.source);
    if (resolved) assertRuntimeReadFields(db, active.document, resolved.table, [resolved.field.id]);
  }
  return {
    ...active,
    headerTable: active.table,
    table: { ...table, fields: runtimeTableFields(db, active.document, table) },
    detail,
  };
}

/** One XF300 invocation: header, read-rule VM, tab restrictions and search positions survive children. */
export type UnloadedHeaderDialog = Omit<
  HeaderDialog,
  'kind' | 'header' | 'rowMode' | 'page' | 'checkedKeys'
> & {
  kind: 'unloaded-after-catch';
  headerValues: RecordValues;
  parameters: ScriptParameters;
  diagnostic: string;
};

export type HeaderTreeOffer = Readonly<{ id: string; label: string }>;

export class HeaderInvocation {
  private ctx: ReturnType<typeof context>;
  readonly rules: RuleExecution;
  private header!: AppRecord;
  /** Reuse the header binding throughout this invocation, including child-triggered rereads. */
  private readonly headerScope: RecordValues = {};
  private tabs: HeaderDialog['tabs'] = [];
  private tab = '';
  private buttons: HeaderDialog['buttons'] = [];
  private disabled = new Set<string>();
  private queries = new Map<string, ExecuteQuery>();
  private pages = new Map<string, AppPage>();
  /** Paging is presentation of a completed native listing, never a second read. */
  private allPages = new Map<string, AppPage>();
  private readSnapshots = new Map<string, BorrowedListCursor>();
  /** XF300 owns one column binding set per tab, not one cell set per fetched row. */
  private detailScopes = new Map<string, RecordValues>();
  /** Checkbox marks per tab, like the original per-tab row models. */
  private checked = new Map<string, Set<string>>();
  private key: RecordValues;
  private initialKeys?: ReturnType<typeof suppliedHeaderKeys>;
  private nullCatch?: NullHeaderKey;
  private readonly treeNodes = new Map<string, RecordValues>();

  get unloadedAfterCatch() {
    return !this.header && this.nullCatch !== undefined;
  }

  treeOffers(): HeaderTreeOffer[] {
    return [...this.treeNodes].map(([id, keys]) => ({
      id,
      label: Object.values(keys).join(' / '),
    }));
  }
  /** The native dialog and its controls belong to the whole invocation. */
  private keyInputValues: RecordValues = {};
  private ownsKeyInputMap = false;
  closedAtEntry = false;
  /** Missing/cancelled keys call closeFunction; cancelWithMessage only sets isClosing. */
  closedByKeyInput = false;
  skipInitialDisplay = false;

  get hasHeader() {
    return !!this.header;
  }

  private get headerValues() {
    return this.native ? this.headerScope : this.header.values;
  }

  /** XF300.java:1184–1190: script cancellation closes this owner. The guest
   * owns the immediate01 mutation, including any subsequent script override. */
  requestClose() {
    this.closedAtEntry = true;
  }

  constructor(
    private db: DatabaseSync,
    functionId: string,
    parameters: ScriptParameters,
    transfer?: MapTransfer,
    private checkRead?: (offer: HeaderReadDialog) => Promise<ExecutionReply>,
    private inputKeys?: (offer: ScriptDialog, fields: ModelField[]) => Promise<ExecutionReply>,
    private readonly native?: Readonly<{
      rules: () => RuleExecution;
      onFault: (error: RuleScriptError | NullHeaderKey) => void;
    }>,
  ) {
    this.ctx = context(db, functionId);
    const { document, fn, table } = this.ctx;
    if (fn.type !== 'XF300') fail('見出し・明細照会の機能を指定してください。');
    if (!native && fn.attributes.StructureTable) fail('共通呼出での構成ツリーは未対応です。');
    if (fn.details.length > MAX_DETAIL_TABS)
      fail('明細タブは20個までです。定義を確認してください: ' + fn.details.length);
    for (const detail of fn.details) {
      try {
        headerInitialReadCount(detail);
      } catch (error) {
        fail((error as Error).message);
      }
    }
    this.initialKeys = native
      ? undefined
      : suppliedHeaderKeys(table, headerKeyFields(fn, table), parameters);
    this.key = this.initialKeys?.key ?? {};
    this.rules = native?.rules() ?? new RuleExecution(db, document, fn.id, parameters, transfer);
    if (native) this.tabs = headerRestrictions(fn, {}).tabs;
  }

  close() {
    for (const snapshot of this.readSnapshots.values()) snapshot.image.clear();
    this.readSnapshots.clear();
    this.rules.close();
  }

  private async readHeader() {
    const { document, fn, table } = this.ctx;
    this.rules.setDynamicTab(null);
    let fetchedFault = false;
    const loaded = await runRuleStepsAsync(
      this.rules,
      loadHeaderSteps(
        this.db,
        this.rules,
        document,
        table,
        fn,
        this.key,
        'AR',
        this.headerScope,
        this.native && {
          isClosing: () => this.closedAtEntry,
          onFetchedFault: (error) => {
            fetchedFault = true;
            this.native!.onFault(error);
          },
        },
      ),
    );
    if (loaded === NO_HEADER_ROW) throw new StorageError('見出しレコードが見つかりません。', 404);
    this.header = loaded;
    // The fetched helper's catch exits before it consumes the tab/button controls.
    if (fetchedFault) return;
    const controls = headerRestrictions(fn, this.rules.parameterMap());
    this.tabs = controls.tabs;
    this.disabled = controls.disabledButtons;
    this.rules.removeMapKeys(
      'parmMap',
      ['DISABLED_TAB_LIST', 'DISABLED_BUTTON_LIST'].filter(
        (key) => !Object.hasOwn(controls.parameters, key),
      ),
    );
  }

  private closeEntry() {
    this.closedByKeyInput = this.closedAtEntry = true;
    this.rules.mergeReturnMap({ RETURN_CODE: '01' });
  }

  /** All launch/reread paths share fetchHeaderRecord's admission/retry loop.
   * Decide once per fetch, before BR/SQL, including parameters changed by a rule
   * before a child-triggered reread (XF300:1956,2051,3542). */
  async read() {
    const { document, fn, table } = this.ctx;
    const fields = headerKeyFields(fn, table);
    const sources = fields.map((field) => ({ source: table.id + '.' + field.id, key: field.id }));
    let supplied;
    this.nullCatch = undefined;
    try {
      supplied = this.initialKeys ?? suppliedHeaderKeys(table, fields, this.rules.parameterMap());
    } catch (error) {
      if (!this.native || !(error instanceof NullHeaderKey)) throw error;
      // The failing qualified slot is never copied over the bare slot. Earlier
      // successful qualified keys still reach the native copy statement.
      this.rules.copyQualifiedParameters(
        sources.slice(
          0,
          fields.findIndex((field) => field.id === error.field),
        ),
      );
      if (!this.header && !Object.keys(this.headerScope).length) {
        for (const field of runtimeTableFields(this.db, document, table))
          this.headerScope[table.id + '.' + field.id] = null;
        for (const reference of table.references)
          for (const field of referenceScopeFields(this.db, document, table, reference))
            this.headerScope[(reference.alias || reference.target) + '.' + field.id] = null;
        this.rules.setDynamicTab(null);
        this.rules.initialize(table, localValues(table, this.headerScope), this.headerScope);
      }
      this.native.onFault(error);
      this.nullCatch = error;
      return;
    }
    this.initialKeys = undefined;
    this.rules.copyQualifiedParameters(sources);
    this.key = supplied.key;
    let message = HEADER_KEY_GUIDE;
    for (;;) {
      if (supplied.required) {
        if (!this.inputKeys) fail('見出しキーの入力待機を利用できません。');
        // requestKeyValues clears only its own reusable result Map (XF300:8915),
        // not its controls and never the original caller's argument Map.
        if (this.ownsKeyInputMap) this.rules.clearOwnedParameters();
        const reply = await this.inputKeys(
          {
            kind: 'input',
            title: this.ctx.fn.name + '・見出しキー',
            message,
            options: [],
            fields: headerKeyDialogFields(fields, this.keyInputValues),
          },
          fields,
        );
        if (reply.cancel) {
          this.closeEntry();
          return;
        }
        this.keyInputValues = Object.fromEntries(
          fields.map((field) => [field.id, String(reply.values[field.id] ?? '')]),
        );
        try {
          this.key = acceptedHeaderKeys(fields, reply.values);
        } catch (error) {
          if (!(error instanceof StorageError) || error.message !== HEADER_KEY_EMPTY) throw error;
          message = HEADER_KEY_EMPTY;
          continue;
        }
        // XF300:1294 rebinds to the dialog's Map; it never clears the caller's Map.
        // Further requests reuse that owned Map and the dialog's retained controls.
        if (this.ownsKeyInputMap) this.rules.putEnteredKeys(this.key);
        else {
          this.rules.rebindParameters(this.key);
          this.ownsKeyInputMap = true;
        }
        this.rules.mergeReturnMap(this.key);
      }
      try {
        await this.readHeader();
        return;
      } catch (error) {
        if (this.native && isOrdinaryScriptFault(error)) {
          this.native.onFault(error);
          return;
        }
        if (!(error instanceof StorageError) || error.status !== 404) throw error;
        if (!supplied.required) {
          this.closeEntry();
          return;
        }
        message = HEADER_KEY_NOT_FOUND;
      }
    }
  }

  async open() {
    await this.read();
    this.skipInitialDisplay = this.closedAtEntry;
    if (this.skipInitialDisplay || (this.native && !this.header && !this.unloadedAfterCatch))
      return '';
    // Original execute(): the first tab lists here once (when readable); every other tab
    // starts empty and lists through its first selection or the search button.
    if (this.shouldList(0)) await this.listTab(this.ctx.fn.details[0]!.id);
    const firstEnabled = this.tabs.findIndex((tab) => tab.enabled);
    this.tab = this.tabs[firstEnabled]?.id ?? '';
    this.setupButtons();
    // Swing fires stateChanged when execute moves selection off disabled tab 0, then execute calls
    // stateChanged explicitly. A zero-row InitialListing tab therefore lists twice in this edge.
    await this.afterTabChange();
    if (firstEnabled > 0) await this.afterTabChange();
    if (this.native) this.loadTreeOffers();
    return this.rules.consumeInitialMessage() ?? '';
  }

  /** XF300 reads one level on initial tree setup. Child identities stay host-side;
   * a reply cannot manufacture a node or supply its own parameter Map. */
  private loadTreeOffers() {
    this.treeNodes.clear();
    const { document, fn, table } = this.ctx;
    const tree = screenStructureLayout(document, fn);
    if (!tree) return;
    if (tree.problems.length) fail(tree.problems[0]!.message);
    const relation = document.tables.find((item) => item.id === tree.table)!;
    const keys = headerKeyFields(fn, table);
    const order = tree.orderBy
      .split(';')
      .filter(Boolean)
      .map((expression) => {
        const match = /^(.*?)(?:\(([AD])\))?$/.exec(expression.trim())!;
        return { field: match[1]!, descending: match[2] === 'D' };
      });
    const fields = [...new Set([...tree.upper, ...tree.child, ...order.map(({ field }) => field)])];
    if (fields.some((id) => !relation.fields.some((field) => field.id === id && !field.virtual)))
      fail('構成ツリーの項目定義を確認してください。');
    const args = this.rules.parameterMap();
    // Unlike fetchHeaderRecord, structure lookup prefers a present bare key.
    const rootKey = keys.map((field) => {
      const value = Object.hasOwn(args, field.id)
        ? args[field.id]
        : args[table.id + '.' + field.id];
      return value == null ? null : isLongTransfer(value) ? value.$xteaLong : String(value);
    });
    if (rootKey.some((value) => value === null)) return;
    const nodes = this.rules.listReadView(this.db, (db) => {
      assertRuntimeReadFields(db, document, relation, fields);
      assertRuntimeReadFields(
        db,
        document,
        table,
        keys.map(({ id }) => id),
      );
      const header = db.prepare(
        `SELECT ${keys.map(({ id }) => quote(id)).join(',')} FROM ${referenceTable(db, document, table)} WHERE ${keys.map(({ id }) => quote(id) + ' = ?').join(' AND ')} LIMIT 1`,
      );
      header.setReadBigInts(true);
      const findHeader = (values: (string | null)[]) => {
        if (values.some((value) => value === null)) return undefined;
        return header.get(
          ...keys.map((field, index) =>
            boundValue(table, field.id, headerKeySqlValue(field, values[index]!)),
          ),
        );
      };
      if (!findHeader(rootKey)) return [];
      const select =
        db.prepare(`SELECT ${tree.child.map(quote).join(',')} FROM ${referenceTable(db, document, relation)}
        WHERE ${tree.upper.map((id) => quote(id) + ' = ?').join(' AND ')}${order.length ? ' ORDER BY ' + order.map(({ field, descending }) => quote(field) + (descending ? ' DESC' : ' ASC')).join(',') : ''} LIMIT 1001`);
      select.setReadBigInts(true);
      const rows = select.all(
        ...tree.upper.map((id, index) => boundNativeValue(relation, id, rootKey[index]!)),
      );
      if (rows.length > 1000) fail('構成ツリーは1000件までです。');
      return rows.flatMap((row) => {
        const node = findHeader(tree.child.map((id) => wire(row[id], true)));
        // Native setup only creates nodes when the corresponding header exists.
        return node
          ? [
              Object.fromEntries(
                keys.map((field) => [field.id, wire(node[field.id], field.type === 'CHAR')]),
              ),
            ]
          : [];
      });
    });
    for (const keys of nodes) this.treeNodes.set(randomUUID(), keys);
  }

  async selectTreeNode(id: string) {
    const keys = this.treeNodes.get(id);
    if (!keys) throw new StorageError('表示された構成ノードを選び直してください。', 409);
    this.treeNodes.delete(id);
    this.rules.rebindParameters(keys);
    this.ownsKeyInputMap = false;
    await this.read();
    // XF300:1426–1443 checks the filter conditions, not whether a tab is enabled.
    for (const detail of this.ctx.fn.details) {
      if (!headerDetailDeferred(detail)) await this.listTab(detail.id);
      else this.clearTab(detail.id);
    }
  }

  private detailIndex(id: string) {
    return this.ctx.fn.details.findIndex((detail) => detail.id === id);
  }

  /** Original read condition: enabled and (no filters, none editable, or InitialListing). */
  private shouldList(index: number) {
    const detail = this.ctx.fn.details[index];
    return Boolean(detail && this.tabs[index]?.enabled && !headerDetailDeferred(detail));
  }

  /** List one tab with its stored search values, without moving the frame's active tab.
   * Internal native flows may require this after a reread disabled the selected tab. */
  private async listTab(id: string) {
    // Internal rerequeries are new native listings, not a stored continuation.
    this.allPages.delete(id);
    const active = this.tab;
    this.tab = id;
    try {
      await this.queryCurrentTab({
        ...this.queries.get(id),
        offset: 0,
        more: undefined,
        readAll: undefined,
        refresh: randomUUID(),
      });
    } finally {
      this.tab = active;
    }
  }

  /** Original clearTableRows: rows and checkbox marks drop; entered search values stay. */
  private clearTab(id: string) {
    this.pages.delete(id);
    this.allPages.delete(id);
    this.readSnapshots.get(id)?.image.clear();
    this.readSnapshots.delete(id);
    this.checked.delete(id);
  }

  /** Original jTabbedPane_stateChanged relists completed empty non-first InitialListing tabs.
   * D13/D14 partial pages are already-listed cursors, even when no row matched yet;
   * entering a tab must not replace their snapshot or replay their row rules. */
  private async afterTabChange() {
    if (!this.tab) return;
    const index = this.detailIndex(this.tab);
    const detail = this.ctx.fn.details[index]!;
    const page = this.pages.get(this.tab);
    if ((page && (page.records.length > 0 || page.hasMore)) || index === 0) return;
    if (!headerDetailAutoList(detail)) return;
    await this.listTab(this.tab);
  }

  private setupButtons() {
    this.buttons = headerButtons(this.ctx.document, this.ctx.fn, this.tab, this.disabled);
  }

  validateTab(id: string) {
    if (!this.tabs.some((tab) => tab.id === id && tab.enabled))
      fail('この明細タブは選択できません。');
  }

  private detailCtx() {
    return detailContext(this.db, this.ctx.fn.id, this.tab);
  }

  private offeredRow(
    tab: string,
    selection: { key: RecordValues; revision: string },
    retained = false,
  ) {
    if (this.unloadedAfterCatch) fail('読み込まれた見出しがありません。');
    const wanted = JSON.stringify(
      Object.entries(selection.key).sort(([a], [b]) => a.localeCompare(b)),
    );
    const row = (retained ? this.allPages : this.pages)
      .get(tab)
      ?.records.find(
        (record) =>
          JSON.stringify(Object.entries(record.key).sort(([a], [b]) => a.localeCompare(b))) ===
            wanted && record.revision === selection.revision,
      );
    if (!row) throw new StorageError('表示された明細行を選び直してください。', 409);
    return row;
  }

  /** A link offer identifies its tab and definition column index (not a browser-supplied
   * function or mapping). It works even where ordinary row activation is disabled. */
  linkedAction(source: string, selection: { key: RecordValues; revision: string }) {
    this.validateTab(this.tab);
    let offer: unknown;
    try {
      offer = JSON.parse(source);
    } catch {
      fail('リンク列の指定が不正です。');
    }
    if (
      !Array.isArray(offer) ||
      offer.length !== 2 ||
      offer[0] !== this.tab ||
      !Number.isInteger(offer[1]) ||
      offer[1] < 0
    )
      fail('現在の明細タブのリンク列を選び直してください。');
    const { document, table, detail } = this.detailCtx();
    const column = detail.columns[offer[1]];
    if (!column?.visible) fail('表示されたリンク列を選び直してください。');
    const row = this.offeredRow(this.tab, selection);
    try {
      return headerLinkedCall(document, table, detail, column, row.values);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }

  /** callLinkedFunction never refreshes rows/header or copies child return values/codes.
   * Only RETURN_TO is routed, using the parent's existing return map. */
  afterLinkedChild(result: ScriptParameters) {
    const target = result.RETURN_TO == null ? '' : String(result.RETURN_TO);
    this.rules.routeReturnTo(target);
    return Boolean(target) && target !== this.ctx.fn.id;
  }

  /** Row replies only concern the server's current tab; forged rows fail against the offered page. */
  validateRow(selection: { key: RecordValues; revision: string }) {
    this.validateTab(this.tab);
    const detail = this.ctx.fn.details.find((item) => item.id === this.tab)!;
    // A checkbox tab only returns through its RETURN_ROWS button, like the original processRow.
    if (headerRowCheckbox(detail)) fail('この明細の行はチェックボックスで選んで返信してください。');
    if (headerRowMode(detail) === 'none') fail('この明細は行を選択できません。');
    return this.offeredRow(this.tab, selection);
  }

  validateRows(selections: { key: RecordValues; revision: string }[]) {
    this.validateTab(this.tab);
    const detail = this.ctx.fn.details.find((item) => item.id === this.tab)!;
    if (!headerRowCheckbox(detail)) fail('この明細タブには選択行を返すボタンがありません。');
    const blocked = [...this.disabled].filter((number) =>
      this.buttons.some((button) => button.action === 'RETURN_ROWS' && button.number === number),
    );
    if (blocked.length) fail('呼出元がボタン番号 ' + blocked[0] + ' を無効にしています。');
    const marks = this.checked.get(this.tab) ?? new Set<string>();
    // Validate any legacy/client-supplied hints, but never let a visible page subset
    // replace the authoritative checked collection (XF300:2090 iterates all rows).
    const supplied = selections.map((selection) => {
      const row = this.offeredRow(this.tab, selection, true);
      if (!marks.has(JSON.stringify(row.key)))
        fail('チェックボックスで選んでいない行は返信できません。');
      return row;
    });
    if (new Set(supplied.map((row) => JSON.stringify(row.key))).size !== supplied.length)
      fail('同じ行を重複して返信できません。');
    const rows = (this.allPages.get(this.tab)?.records ?? []).filter((row) =>
      marks.has(JSON.stringify(row.key)),
    );
    if (!rows.length) fail('チェックボックスで返信する行を選んでください。');
    // Retained model order already includes any explicit column resort.
    return rows;
  }

  /** Checkbox toggling keeps its marks inside the invocation; a re-listed tab drops them. */
  validateCheck(selection: { key: RecordValues; revision: string }) {
    this.validateTab(this.tab);
    const detail = this.ctx.fn.details.find((item) => item.id === this.tab)!;
    if (!headerRowCheckbox(detail)) fail('この明細タブには選択行を返すボタンがありません。');
    return this.offeredRow(this.tab, selection);
  }

  toggleCheck(selection: { key: RecordValues; revision: string }) {
    const row = this.validateCheck(selection);
    const marks = this.checked.get(this.tab) ?? new Set<string>();
    const mark = JSON.stringify(row.key);
    if (marks.has(mark)) marks.delete(mark);
    else marks.add(mark);
    this.checked.set(this.tab, marks);
  }

  /** processRow: without a DetailFunction the row returns to the caller; otherwise it opens the child. */
  rowAction(selection: { key: RecordValues; revision: string }): {
    call?: { functionId: string; parameters: ScriptParameters };
  } {
    const row = this.validateRow(selection);
    const { document, fn, table, detail } = this.detailCtx();
    if (headerRowMode(detail) !== 'call') {
      const columns = headerRowColumns(
        document,
        table,
        headerRowSources(detail, table),
        row.values,
      );
      this.rules.mergeReturnMap(headerRowReturn(fn, table.id, this.header.values, columns));
      return {};
    }
    return {
      call: headerRowCall(
        detail,
        document,
        table,
        row,
        fn,
        this.rules.parameterMap(),
        this.header.values,
      ),
    };
  }

  /** RETURN_ROWS button: merge selected rows into the return map; close only when RETURN_TO was set. */
  rowsReturn(selections: { key: RecordValues; revision: string }[]) {
    const rows = this.validateRows(selections);
    const { document, fn, table, detail } = this.detailCtx();
    const sources = headerRowSources(detail, table);
    const returned = headerRowsReturn(
      document,
      table,
      fn,
      table.id,
      this.header.values,
      sources,
      rows.map((row) => row.values),
    );
    this.rules.mergeReturnMap(returned);
    const route = this.rules.returnMap().RETURN_TO;
    const target = route == null ? '' : String(route);
    if (target === this.ctx.fn.id) this.rules.routeReturnTo(target);
    return Boolean(target) && target !== this.ctx.fn.id;
  }

  /** Row child codes 10/20/30 re-read the header and re-list the current tab unconditionally,
   * unlike numbered buttons. Any non-null child RETURN_TO (including '') merges the child map
   * before returnTo routing. */
  async afterRowChild(result: ScriptParameters, graph?: MapTransfer) {
    const code = String(result.RETURN_CODE ?? '00');
    if (['10', '20', '30'].includes(code)) {
      await this.read();
      if (this.native ? this.closedByKeyInput : this.closedAtEntry) return true;
      await this.listTab(this.tab);
    }
    if (result.RETURN_TO != null) {
      this.rules.mergeReturnMap(result, graph?.returned);
      this.rules.routeReturnTo(result.RETURN_TO);
    }
    const target = result.RETURN_TO == null ? '' : String(result.RETURN_TO);
    return Boolean(target) && target !== this.ctx.fn.id;
  }

  validateFilterQuery(query: ExecuteQuery) {
    this.validateTab(this.tab);
    const detail = this.ctx.fn.details.find((item) => item.id === this.tab)!;
    let filters: unknown;
    try {
      filters = JSON.parse(query.filters ?? '{}');
    } catch {
      fail('検索条件の形式が不正です。');
    }
    if (!filters || typeof filters !== 'object' || Array.isArray(filters))
      fail('検索条件の形式が不正です。');
    for (const [index, value] of Object.entries(filters)) {
      if (
        !/^(?:0|[1-9]\d*)$/.test(index) ||
        !detail.filters[Number(index)] ||
        (value !== null && typeof value !== 'string')
      )
        fail('検索条件への引数が不正です。');
      const field = detail.filters[Number(index)]!;
      if (
        optionTokens(field.options).some((option) =>
          ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(option),
        )
      ) {
        const fixed =
          this.pages.get(this.tab)?.filterDefaults?.[index] ?? filterInitialValue(field.options);
        if (value !== (fixed ?? '')) fail('変更できない検索条件です: ' + field.source);
      }
    }
  }

  /** The XF300 filter component sends its current tab's filter values and a self RETURN_TO.
   * Validate every supplied index before entering a child; a browser cannot change locked
   * or hidden filters by forging a reply. The parent query/page and rule VM stay alive. */
  filterPrompt(source: string, values: ScriptParameters) {
    this.validateTab(this.tab);
    const { document, fn } = this.ctx;
    const detail = fn.details.find((item) => item.id === this.tab)!;
    const matching = detail.filters.filter((field) => field.source === source);
    if (
      matching.length !== 1 ||
      !promptCall(matching[0]!.options) ||
      optionTokens(matching[0]!.options).some((option) =>
        ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(option),
      )
    )
      fail('この明細の検索条件から候補を呼び出せません。');
    const previous: RecordValues = JSON.parse(this.queries.get(this.tab)?.filters ?? '{}');
    const supplied: RecordValues = {};
    for (const [index, value] of Object.entries(values)) {
      if (
        !/^(?:0|[1-9]\d*)$/.test(index) ||
        !detail.filters[Number(index)] ||
        (value !== null && typeof value !== 'string')
      )
        fail('検索条件への引数が不正です。');
      const field = detail.filters[Number(index)]!;
      const options = optionTokens(field.options);
      if (options.some((option) => ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(option))) {
        const fixed =
          previous[index] ??
          this.pages.get(this.tab)?.filterDefaults?.[index] ??
          filterInitialValue(field.options);
        if (value !== (fixed ?? '')) fail('変更できない検索条件です: ' + field.source);
      }
      supplied[index] = value as string | null;
    }
    const call = promptCall(matching[0]!.options)!;
    const target = recordPromptFunction(document, call);
    const parameters = {
      ...promptParameters(call, (name) => {
        const index = detail.filters.findIndex((filter) => filter.source === name);
        if (index < 0) return undefined;
        if (Object.hasOwn(supplied, String(index))) return supplied[String(index)];
        if (Object.hasOwn(previous, String(index))) return previous[String(index)];
        return (
          this.pages.get(this.tab)?.filterDefaults?.[String(index)] ??
          filterInitialValue(detail.filters[index]!.options)
        );
      }),
      RETURN_TO: fn.id,
    };
    return { functionId: target.id, parameters, call, supplied, tab: this.tab };
  }

  /** Preserve the parent editor's unsent filter draft before suspending it. A child cancel,
   * normal 99, or exception cannot restore a stale query or re-read the offered page. */
  retainFilterInput(target: ReturnType<HeaderInvocation['filterPrompt']>) {
    const query = this.queries.get(target.tab) ?? {};
    const previous = JSON.parse(query.filters ?? '{}') as RecordValues;
    this.queries.set(target.tab, {
      ...query,
      filters: JSON.stringify({ ...previous, ...target.supplied }),
    });
  }

  applyFilterPrompt(
    target: ReturnType<HeaderInvocation['filterPrompt']>,
    returned: ScriptParameters,
  ) {
    const { document, fn } = this.ctx;
    const detail = fn.details.find((item) => item.id === target.tab)!;
    const selected = recordPromptFunction(document, target.call);
    // Route before converting GET values, as in the source filter action. A closing
    // ancestor/MENU reply must not fail because it also contains an irrelevant value.
    const route = returned.RETURN_TO == null ? '' : String(returned.RETURN_TO);
    if (route) {
      this.rules.routeReturnTo(route);
      if (route !== fn.id) return true;
    }
    const mapped = promptResult(target.call, returned, document, selected, 'non99');
    const previous = JSON.parse(this.queries.get(target.tab)?.filters ?? '{}') as RecordValues;
    const filters = { ...previous };
    for (const [index, field] of detail.filters.entries()) {
      if (
        Object.hasOwn(mapped, field.source) &&
        !optionTokens(field.options).some((option) =>
          ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(option),
        )
      )
        filters[String(index)] = mapped[field.source]!;
    }
    if (Object.keys(mapped).length) {
      const query = this.queries.get(target.tab) ?? {};
      this.queries.set(target.tab, { ...query, filters: JSON.stringify(filters), offset: 0 });
    }
    return false;
  }

  async selectTab(id: string) {
    this.validateTab(id);
    this.tab = id;
    this.setupButtons();
    await this.afterTabChange();
  }

  button(id: string) {
    const button = this.buttons.find((button) => button.id === id && button.enabled);
    if (!button) fail('この見出し・明細画面では実行できない操作です。');
    return button;
  }

  target(id: string) {
    const button = this.button(id),
      { fn } = this.ctx;
    const detail = fn.details.find((detail) => detail.id === this.tab)!;
    const parameters = this.rules.parameterMap();
    if (button.action === 'HEADER')
      return headerCallTarget(fn.attributes.HeaderFunction ?? '', parameters, true);
    if (button.action === 'ADD')
      return headerCallTarget(
        (detail.attributes.DetailFunction ?? '').split(',')[0]!,
        parameters,
        false,
      );
    if (button.action.startsWith('CALL('))
      return headerCallTarget(button.action.slice(5, -1), parameters, true);
    fail('このボタンには呼出先がありません。');
  }

  async query(query: ExecuteQuery) {
    this.validateFilterQuery(query);
    // Browser/API searches remain forbidden for disabled tabs. Internal original-driver flows use
    // listTab instead because processRow lists its selected tab without an enabled check.
    this.validateTab(this.tab);
    return this.queryCurrentTab(query);
  }

  private async queryCurrentTab(query: ExecuteQuery): Promise<AppPage | undefined> {
    try {
      return await this.readCurrentTab(query);
    } catch (error) {
      if (!this.native || !isOrdinaryScriptFault(error)) throw error;
      this.native.onFault(error);
      this.clearTab(this.tab);
    } finally {
      if (this.native) this.rules.setDynamicTab(null);
    }
  }

  /** Inspect only retained offer state: callable before reacquiring the SQL view. */
  validateOfferedQuery(query: ExecuteQuery) {
    this.validateFilterQuery(query);
    this.#queryPosition(query);
    const { document, fn } = this.ctx;
    const detail = fn.details.find((item) => item.id === this.tab)!;
    const table = document.tables.find(({ id }) => id === detail.table)!;
    if (query.sort && !sourceField(document, table, query.sort))
      fail('検索・並べ替えに使える項目がありません: ' + query.sort);
    const promptLists = this.pages.get(this.tab)?.filterPromptLists;
    for (const [index, value] of Object.entries(
      JSON.parse(query.filters ?? '{}') as RecordValues,
    )) {
      const item = detail.filters[Number(index)]!;
      const field = sourceField(document, table, item.source)?.field;
      if (!field) fail('検索条件の項目を確認してください: ' + item.source);
      validateOfferedFilterValue(field, item.options, value, promptLists?.[index]);
    }
  }

  #queryPosition(query: ExecuteQuery) {
    query = {
      ...query,
      // Omitted identity is an existing owner/page request, not an implicit search.
      refresh: query.refresh ?? this.queries.get(this.tab)?.refresh,
      search: query.search ?? '',
      offset: Number(query.offset ?? 0),
      direction: query.direction ?? 'asc',
      filters: JSON.stringify(
        Object.fromEntries(
          Object.entries(JSON.parse(query.filters ?? '{}') as RecordValues).sort(([a], [b]) =>
            a.localeCompare(b),
          ),
        ),
      ),
    };
    const previous = this.queries.get(this.tab);
    const all = this.allPages.get(this.tab);
    const detail = this.ctx.fn.details.find((item) => item.id === this.tab)!;
    const pagedRead = headerInitialReadCount(detail) === 0;
    let continuation = pagedRead && (query.more === true || query.more === 'true');
    const sameQuery = (a: ExecuteQuery | undefined, b: ExecuteQuery) =>
      !!a &&
      isDeepStrictEqual(
        { ...a, offset: 0, more: undefined, readAll: undefined },
        { ...b, offset: 0, more: undefined, readAll: undefined },
      );
    if (
      pagedRead &&
      all?.hasMore &&
      sameQuery(previous, query) &&
      (query.readAll === true || query.readAll === 'true')
    ) {
      query = { ...query, more: true, offset: all.readCount };
      continuation = true;
    }
    if (
      continuation &&
      (!all?.hasMore || !sameQuery(previous, query) || Number(query.offset) !== all.readCount)
    )
      fail('続きの読取位置が変わりました。再検索してください。');
    if (
      pagedRead &&
      all?.hasMore &&
      !continuation &&
      sameQuery(previous, query) &&
      Number(query.offset) > 0 &&
      Number(query.offset) >= all.records.length
    )
      fail('未読のページです。次のページまたは全件読取を選んでください。');
    return { query, previous, all, pagedRead, continuation, sameQuery };
  }

  private async readCurrentTab(input: ExecuteQuery): Promise<AppPage> {
    const { query, previous, all, pagedRead, continuation, sameQuery } = this.#queryPosition(input);
    const { document, fn, headerTable, table, detail } = this.detailCtx();
    if (
      pagedRead &&
      all &&
      !continuation &&
      sameQuery(previous, query) &&
      !(all.hasMore && (query.readAll === true || query.readAll === 'true'))
    ) {
      const offset = Number(query.offset ?? 0);
      const page = {
        ...all,
        records: all.records.slice(offset, offset + DEFAULT_LIST_PAGE_SIZE),
        offset,
        limit: DEFAULT_LIST_PAGE_SIZE,
      };
      this.queries.set(this.tab, { ...query });
      this.pages.set(this.tab, page);
      return page;
    }
    if (
      all &&
      !all.hasMore &&
      previous &&
      (previous.sort !== query.sort || previous.direction !== query.direction) &&
      (previous.search ?? '') === (query.search ?? '') &&
      (previous.filters ?? '{}') === (query.filters ?? '{}') &&
      previous.refresh === query.refresh
    ) {
      const ordering = compileQuery(
        this.db,
        document,
        table,
        detailFunction(fn, detail),
        { ...query, offset: 0, more: undefined },
        detailCondition(headerTable, table, detail, this.headerValues, this.unloadedAfterCatch),
        true,
      ).retainedOrder;
      const sorted = { ...all, records: selectEvaluated(all.records, ordering, 0, -1).records };
      const page = { ...sorted, records: sorted.records.slice(0, 50), offset: 0, limit: 50 };
      this.allPages.set(this.tab, sorted);
      this.queries.set(this.tab, { ...query, offset: 0 });
      this.pages.set(this.tab, page);
      return page;
    }
    if (all && !continuation && Number(query.offset ?? 0) > 0 && sameQuery(previous, query)) {
      const offset = Number(query.offset ?? 0);
      const page = { ...all, offset, limit: 50, records: all.records.slice(offset, offset + 50) };
      this.queries.set(this.tab, { ...query });
      this.pages.set(this.tab, page);
      return page;
    }
    // Moving back to the first display page is also a redraw, not a native reread.
    if (all && !continuation && Number(previous?.offset ?? 0) > 0 && sameQuery(previous, query)) {
      const page = { ...all, offset: 0, limit: 50, records: all.records.slice(0, 50) };
      this.queries.set(this.tab, { ...query });
      this.pages.set(this.tab, page);
      return page;
    }
    this.rules.setDynamicTab(this.tab);
    const scoped = detailFunction(fn, detail);
    const prequeryBr = detailPrequeryBr(table, scoped, detail);
    if (prequeryBr && !continuation)
      await this.rules.evaluateAsync(
        table,
        scoped,
        {},
        'BR',
        '',
        undefined,
        { ...this.headerValues },
        undefined,
        true,
        'QUERY',
      );
    const parameters = this.rules.parameterMap();
    const filters = Object.fromEntries(
      detail.filters
        .filter((field) => Object.hasOwn(parameters, field.source))
        .map((field) => {
          const value = parameters[field.source];
          if (
            value !== null &&
            !isLongTransfer(value) &&
            !['string', 'number', 'boolean'].includes(typeof value)
          )
            fail('明細検索の引数が不正です: ' + field.source);
          return [
            field.source,
            value == null ? null : isLongTransfer(value) ? value.$xteaLong : String(value),
          ];
        }),
    );
    // XF300:1543–1719: SQL limits source rows; only rows passing the primary
    // AR/BR() selection advance blockRows. A short/rejected block finishes without
    // another offer. Exact full blocks offer even at EOF (no speculative read).
    let countUnit = pagedRead ? DEFAULT_LIST_PAGE_SIZE : headerInitialReadCount(detail);
    let fromRow = continuation ? all!.readCount! : 0;
    let records: AppRecord[] = continuation ? [...all!.records] : [];
    let page!: AppPage;
    const condition = detailCondition(
      headerTable,
      table,
      detail,
      this.headerValues,
      this.unloadedAfterCatch,
    );
    if (!continuation) {
      this.readSnapshots.get(this.tab)?.image.clear();
      this.readSnapshots.set(this.tab, { image: new ListReadSnapshot() });
    }
    const image = this.readSnapshots.get(this.tab);
    const readQuery = {
      ...query,
      readSnapshot: this.native ? undefined : image?.image,
      more: query.more === true || query.more === 'true',
      offset: 0,
      parameters: JSON.stringify(filters),
      pagedRead,
    };
    const scope = this.detailScopes.get(this.tab) ?? {};
    this.detailScopes.set(this.tab, scope);
    for (;;) {
      let primaryAccepted = 0;
      const block = await runRuleStepsAsync(
        this.rules,
        listRecordSteps(
          this.db,
          this.rules,
          document,
          table,
          scoped,
          { ...readQuery, offset: fromRow },
          condition,
          this.headerValues,
          false,
          countUnit || -1,
          false,
          'AR',
          undefined,
          false,
          {
            primaryAccepted: () => primaryAccepted++,
            scope,
            freeze: !!this.native,
            image: this.native && pagedRead ? image : undefined,
          },
        ),
      );
      records.push(...block.records);
      page = {
        ...block,
        // Each offered/cached wait owns its row collection. Later blocks append to
        // the accumulator, never to a previously published response (including replays).
        records: [...records],
        offset: 0,
        limit: records.length,
        readCount: fromRow + (block.readCount ?? 0),
      };
      if (pagedRead || !countUnit || primaryAccepted !== countUnit) break;
      if (!this.checkRead) fail('InitialReadCountの対話には共通実行を使用してください。');
      const reply = await this.checkRead({
        kind: 'headerRead',
        functionId: fn.id,
        tab: detail.id,
        title: '明細の追加読取',
        message: detail.name || detail.table,
        options: [],
        fields: [],
        page,
        nextRow: fromRow + countUnit + 1,
        countUnit,
      });
      if (reply.cancel) break;
      fromRow = Number(reply.values.nextRow) - 1;
      countUnit = Number(reply.values.countUnit);
      if (fromRow < 0 || countUnit < 1) break;
      if (reply.choice === 1) records = []; // restart clears rows, not the VM/variants
      if (reply.choice === 2) countUnit = 0; // Web convenience: read all remaining
    }
    this.rules.setDynamicTab(null);
    // XF300:1576–1719 runs AS once after the complete native read loop. D13
    // windows are suspension points, not repeated searches/summaries. Arbitrary
    // AS SQL/session/external effects cannot safely be deduplicated per prefix.
    if (!pagedRead || !page.hasMore)
      await this.rules.evaluateAsync(
        headerTable,
        fn,
        localValues(headerTable, this.headerValues),
        'AR',
        'AS()',
        undefined,
        this.headerValues,
      );
    // XF300:1719–1733: AS precedes the working-row sort. Physical OrderBy remains
    // the original SQL order, even if AR changed those cells' displayed values.
    const compiled = compileQuery(this.db, document, table, scoped, readQuery, condition, true);
    page = {
      ...page,
      records: compiled.deferredOrder
        ? selectEvaluated(records, compiled.retainedOrder, 0, -1).records
        : records,
    };
    page = {
      ...page,
      total: pagedRead && page.hasMore ? page.total : page.records.length,
      offset: 0,
      limit: DEFAULT_LIST_PAGE_SIZE,
      ...(pagedRead ? { loadedCount: page.records.length } : {}),
    };
    this.allPages.set(this.tab, page);
    const offset =
      pagedRead && continuation
        ? query.readAll === true || query.readAll === 'true'
          ? 0
          : Math.min(
              all!.records.length,
              Math.max(
                0,
                Math.floor((page.records.length - 1) / DEFAULT_LIST_PAGE_SIZE) *
                  DEFAULT_LIST_PAGE_SIZE,
              ),
            )
        : Number(query.offset ?? 0);
    const displayed = { ...page, offset, records: page.records.slice(offset, offset + 50) };
    this.queries.set(this.tab, { ...query, offset });
    this.pages.set(this.tab, displayed);
    if (!continuation) this.checked.set(this.tab, new Set());
    return displayed;
  }

  /** OUTPUT covers the retained read set, never silently just its display slice. */
  outputPage() {
    return this.allPages.get(this.tab) ?? this.pages.get(this.tab);
  }

  dialog(message = ''): HeaderDialog {
    const detail = this.ctx.fn.details.find((item) => item.id === this.tab);
    return {
      kind: 'header',
      functionId: this.ctx.fn.id,
      title: this.ctx.fn.name,
      message,
      options: [],
      fields: [],
      header:
        this.native && this.header
          ? { ...this.header, values: { ...this.header.values, ...this.headerScope } }
          : this.header,
      tabs: this.tabs,
      tab: this.tab,
      rowMode: detail ? headerRowMode(detail) : 'none',
      checkedKeys: [...(this.checked.get(this.tab) ?? [])],
      query: this.queries.get(this.tab) ?? {},
      page: this.pages.get(this.tab),
      buttons: this.buttons,
    };
  }

  unloadedDialog(message = ''): UnloadedHeaderDialog {
    const {
      header: _header,
      rowMode: _rowMode,
      page: _page,
      checkedKeys: _checkedKeys,
      ...controls
    } = this.dialog(message);
    return {
      ...controls,
      kind: 'unloaded-after-catch',
      headerValues: { ...this.headerScope },
      parameters: this.rules.parameterMap(),
      diagnostic: this.nullCatch!.message,
    };
  }

  async afterChild(action: string, result: ScriptParameters) {
    const code = String(result.RETURN_CODE ?? '00');
    let close = false;
    if (action !== 'ADD' && code === '30') {
      this.rules.mergeReturnMap({ RETURN_CODE: '30' });
      close = true;
    } else if (
      (action === 'HEADER' && code === '20') ||
      (action.startsWith('CALL(') && ['10', '20'].includes(code))
    ) {
      await this.read();
      if (this.native ? this.closedByKeyInput : this.closedAtEntry) return true;
      // Original HEADER-20/CALL-10/20 loop: every readable tab re-lists now; the rest are
      // cleared (rows dropped) and wait for the search button.
      for (const [index, tab] of this.tabs.entries()) {
        if (this.shouldList(index)) await this.listTab(tab.id);
        else this.clearTab(tab.id);
      }
      // Reads and detail rules can replace, remove from or clear the VM return map. The latest map
      // is authoritative; merging it into the pre-read snapshot would revive deleted keys.
      if (this.native && action === 'HEADER') this.loadTreeOffers();
      this.rules.mergeReturnMap({ RETURN_CODE: code });
    } else if (action === 'ADD' && code === '10') {
      // Original ADD-10 refreshes only the selected tab, or clears it when deferred.
      if (this.shouldList(this.detailIndex(this.tab))) await this.listTab(this.tab);
      else this.clearTab(this.tab);
      this.rules.mergeReturnMap({ RETURN_CODE: code });
    }
    const target = result.RETURN_TO == null ? '' : String(result.RETURN_TO);
    this.rules.routeReturnTo(target);
    if (target && target !== this.ctx.fn.id) close = true;
    return close;
  }

  result(exitButton = false) {
    const returned = this.rules.returnMap();
    if (exitButton) returned.RETURN_TO = '';
    return { parameters: this.rules.parameterMap(), returnMap: returned };
  }
}
function detailCondition(
  headerTable: ModelTable,
  table: ModelTable,
  detail: ModelDetail,
  values: RecordValues,
  initialized = false,
) {
  const mapping = detailKeyMapping(headerTable, table, detail);
  if (!mapping.length || mapping.some((pair) => !pair.detail))
    fail('見出しと明細のキー対応を確認してください。');
  return {
    sql: mapping.map((pair) => quote(pair.detail) + ' = ?').join(' AND '),
    params: mapping.map((pair) => {
      const value = values[headerTable.id + '.' + pair.header];
      if (value != null) return boundValue(table, pair.detail, value);
      const field = initialized && headerTable.fields.find((field) => field.id === pair.header);
      const child =
        field && table.fields.find((field) => field.id === pair.detail && !field.virtual);
      if (!field || !child) fail('見出しと明細のキー対応を確認してください。');
      const operand = initializedHeaderSearchValue(field, child);
      // An equality search against SQL NULL matches no rows, even on a NOT NULL key.
      return operand === null ? null : boundValue(table, pair.detail, operand);
    }),
  };
}
// ReadScope is an authored definition target. Query rules run once before SQL;
// row rules run on initialized cells for each fetched row, including mixed sets.
function detailPrequeryBr(table: ModelTable, fn: ModelFunction, detail: ModelDetail): boolean {
  return [...table.scripts, ...detail.scripts].some(
    (script) => hasRuleEvent(script, 'BR') && script.attributes.ReadScope === 'QUERY',
  );
}
function detailFunction(fn: ModelFunction, detail: ModelDetail): ModelFunction {
  return {
    ...fn,
    table: detail.table,
    columns: detail.columns,
    fields: detail.columns,
    filters: detail.filters,
    scripts: detail.scripts,
    attributes: detail.attributes,
  };
}
export function applicationDetail(
  db: DatabaseSync,
  functionId: string,
  detailId: string,
  key: RecordValues,
  query: Parameters<typeof applicationList>[2],
) {
  return transaction(db, () => {
    const { document, fn, headerTable, table, detail } = detailContext(db, functionId, detailId);
    return withRules(db, document, fn, (rules) => {
      const header = loadHeader(db, rules, document, headerTable, fn, key);
      return readApplicationDetailPage(
        db,
        rules,
        { document, fn, headerTable, table, detail },
        header,
        query,
      );
    });
  });
}
function readApplicationDetailPage(
  db: DatabaseSync,
  rules: RuleExecution,
  {
    document,
    fn,
    headerTable,
    table,
    detail,
  }: Pick<ReturnType<typeof detailContext>, 'document' | 'fn' | 'headerTable' | 'table' | 'detail'>,
  header: AppRecord,
  query: RuntimeQuery,
) {
  // Native XF300 switches to the current tab before running its rules, then
  // returns to uncached header evaluation after the list.
  if (fn.type === 'XF300') rules.setDynamicTab(detail.id);
  const scoped = detailFunction(fn, detail);
  if (detailPrequeryBr(table, scoped, detail))
    rules.evaluate(
      table,
      scoped,
      {},
      'BR',
      '',
      undefined,
      { ...header.values },
      undefined,
      true,
      'QUERY',
    );
  const page = listRecords(
    db,
    rules,
    document,
    table,
    scoped,
    query,
    detailCondition(headerTable, table, detail, header.values),
    header.values,
    false,
    50,
    false,
  );
  if (fn.type === 'XF300') {
    rules.setDynamicTab(null);
    runScopedRule(db, rules, document, headerTable, fn, header.values, 'AR', 'AS()');
  }
  return page;
}

export function writeApplicationRecord(
  db: DatabaseSync,
  functionId: string,
  operation: 'create' | 'update' | 'delete',
  input: RecordWrite,
): AppRecord | null {
  return transaction(db, () => {
    const ctx = context(db, functionId);
    if (ctx.fn.type !== 'XF200') fail('この機能は単票編集ではありません。');
    return withRules(db, ctx.document, ctx.fn, (rules) =>
      persistWrite(db, rules, ctx.document, prepareWrite(db, rules, ctx, operation, input)),
    );
  });
}
type SyncRecordOperation = 'create' | 'update' | 'delete';
type DirectRecordOperation = SyncRecordOperation | 'read';
export type SyncRecordOutcome =
  | { kind: 'closed'; returnMap: ScriptParameters }
  | { kind: 'checkpoint-conflict'; conflict: WorkspaceMergeConflict }
  | {
      kind: 'action';
      value: { kind: 'written'; record: AppRecord | null; returnMap: ScriptParameters };
      receipt: WorkspaceCommitReceipt;
    };

export type SyncRecordReadOutcome =
  | Exclude<SyncRecordOutcome, { kind: 'action' }>
  | { kind: 'read'; record: AppRecord };
type DirectRecordOutcome = SyncRecordOutcome | SyncRecordReadOutcome;

type DirectRecordOwner = SyncReadOwner & {
  authorizeRetry: (functionId: string, conflict?: WorkspaceMergeConflict) => void;
  bindView: (view: DatabaseSync) => () => void;
  reserve?: (attemptId: string) => () => void;
  onNativeClose?: (returnCode: string) => void;
  independent?: import('./application-independent-operators').IndependentOperators;
  notice?: (message: string) => void;
  reserveNumbers?: () => RecordValues;
};

export type DirectRecordRetry = { checkpointId: string; retryId: string };
const retireDirectRecord = terminalHostError(new Error('Direct XF200 retired.'));

function recordDelivery<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** One-shot direct XF200 bindings. Keep an interrupted checkpoint
 * and its exact request behind the authenticated host registration. */
export function openSyncRecordOwner(
  ownership: DirectRecordOwner,
  functionId: string,
  onCommit: () => void,
) {
  type Turn = {
    operation: DirectRecordOperation;
    input: RecordWrite;
    delivery: ReturnType<typeof recordDelivery<DirectRecordOutcome>>;
    parked?: () => void;
    cancel?: () => void;
    closing?: boolean;
    finished?: Promise<void>;
    conflict?: WorkspaceMergeConflict;
    original?: Promise<DirectRecordOutcome>;
    retries?: Map<string, { checkpointId: string; result: Promise<DirectRecordOutcome> }>;
  };
  const turns = new Map<string, Turn>();
  let active: Turn | undefined;
  const run = (
    operation: DirectRecordOperation,
    id: string,
    input: RecordWrite,
    retry: boolean | DirectRecordRetry = false,
  ): Promise<DirectRecordOutcome> => {
    ownership.authorize(functionId);
    const prior = turns.get(id);
    if (prior) {
      if (prior.operation !== operation || !isDeepStrictEqual(prior.input, input))
        throw new StorageError('同じ操作IDに異なる入力は指定できません。', 409);
      if (typeof retry === 'object') {
        const retries = (prior.retries ??= new Map());
        const repeated = retries.get(retry.retryId);
        if (repeated?.checkpointId === retry.checkpointId) return repeated.result;
        if (
          repeated ||
          !prior.parked ||
          prior.conflict?.checkpoint.checkpointId !== retry.checkpointId ||
          retries.size >= 128
        )
          throw new StorageError('単票の確定要求が見つかりません。', 409);
        ownership.authorizeRetry(functionId, prior.conflict);
        prior.parked();
        retries.set(retry.retryId, {
          checkpointId: retry.checkpointId,
          result: prior.delivery.promise,
        });
        return prior.delivery.promise;
      }
      if (retry) {
        ownership.authorizeRetry(functionId, prior.conflict);
        prior.parked?.();
      }
      return !retry && prior.original ? prior.original : prior.delivery.promise;
    }
    if (retry || active || (!ownership.reserve && turns.size >= 128))
      throw new StorageError('単票の操作を続行できません。', 409);
    const request = structuredClone(input);
    const turn: Turn = {
      operation,
      input: request,
      delivery: recordDelivery<DirectRecordOutcome>(),
    };
    const release = ownership.reserve?.(id);
    // The durable claim survives eviction. A forgotten ID can only be refused,
    // never dispatched again, even across Session/revision boundaries.
    if (ownership.reserve && turns.size >= 128) turns.delete(turns.keys().next().value!);
    turns.set(id, turn);
    active = turn;
    const settle = (result: DirectRecordOutcome | Error) => {
      active = undefined;
      release?.();
      if (result instanceof Error) turn.delivery.reject(result);
      else turn.delivery.resolve(result);
    };
    turn.finished = runSyncRecordWrite(
      ownership,
      functionId,
      operation,
      request,
      onCommit,
      (conflict, retryCheckpoint) => {
        if (turn.closing) return Promise.reject(retireDirectRecord);
        turn.conflict = conflict;
        if (ownership.reserve) turn.original ??= turn.delivery.promise;
        const continuation = recordDelivery<TransactionCheckpointOutcome>();
        turn.parked = () => {
          const outcome = retryCheckpoint();
          if (outcome.kind === 'refused')
            throw new StorageError('単票の確定を再開できません。', 409);
          turn.parked = undefined;
          turn.cancel = undefined;
          turn.delivery = recordDelivery<DirectRecordOutcome>();
          continuation.resolve(outcome);
        };
        turn.cancel = () => {
          turn.cancel = turn.parked = undefined;
          continuation.reject(retireDirectRecord);
        };
        turn.delivery.resolve({ kind: 'checkpoint-conflict', conflict });
        return continuation.promise;
      },
    ).then(settle, (error) => settle(error instanceof Error ? error : terminalHostError(error)));
    return turn.delivery.promise;
  };
  return Object.freeze({
    projectId: ownership.coordinator.session.projectId,
    definitionId: ownership.coordinator.session.definitionId,
    definitionRevision: ownership.coordinator.session.definitionRevision,
    functionId,
    async close() {
      const running = active;
      if (!running) return;
      running.closing = true;
      running.cancel?.();
      await running.finished;
    },
    async run(
      operation: SyncRecordOperation,
      id: string,
      input: RecordWrite,
      retry?: boolean | DirectRecordRetry,
    ): Promise<SyncRecordOutcome> {
      const result = await run(operation, id, input, retry);
      if (result.kind === 'read') throw new Error('Unexpected direct record read.');
      return result;
    },
    async read(
      id: string,
      key: RecordValues,
      retry?: DirectRecordRetry,
    ): Promise<SyncRecordReadOutcome> {
      const result = await run(
        'read',
        id,
        { key, values: {}, definitionRevision: ownership.coordinator.session.definitionRevision },
        retry,
      );
      if (result.kind === 'action') throw new Error('Unexpected direct record write.');
      return result;
    },
  });
}

async function runSyncRecordWrite(
  ownership: DirectRecordOwner,
  functionId: string,
  operation: DirectRecordOperation,
  input: RecordWrite,
  onCommit: () => void,
  park: (
    conflict: WorkspaceMergeConflict,
    retry: () => TransactionCheckpointOutcome,
  ) => Promise<TransactionCheckpointOutcome>,
): Promise<DirectRecordOutcome> {
  const { coordinator } = ownership;
  const loan = coordinator.borrow(randomUUID());
  if (loan.kind !== 'owned') throw new StorageError('単票の取引を開始できません。', 409);
  const { owner } = loan;
  let pinned: DatabaseSync | undefined;
  let rules: RuleExecution | undefined;
  let projection: RegisteredOfferProjection | undefined;
  let unbind: (() => void) | undefined;
  const check = (view: DatabaseSync) => {
    ownership.authorize(functionId);
    const session = runtimeSession(view);
    const expected = coordinator.session;
    if (
      !view.isOpen ||
      !view.isTransaction ||
      (pinned && pinned !== view) ||
      session.id !== expected.sessionId ||
      session.document !== expected.definitionId ||
      session.revision !== expected.definitionRevision ||
      TableEvaluators.inOperation(view) ||
      operatorStatementTurn(view)
    )
      throw terminalHostError(new Error('Direct XF200 has an invalid Session view.'));
    authorizeConnection(view);
  };
  const withView = <T>(read: (view: DatabaseSync) => T) =>
    coordinator.manual(owner, (view) => {
      try {
        check(view);
      } catch (error) {
        throw terminalHostError(error);
      }
      return read(view);
    });
  const rewind = () => {
    withView(assertTransactionCheckpointAllowed);
    const outcome = coordinator.rewind(owner);
    if (outcome.kind !== 'rewound')
      throw terminalHostError(new Error('Direct XF200 rewind failed.'));
    withView(() => {});
  };
  const releaseView = () => {
    unbind?.();
    const returned = coordinator.retire(owner);
    if (
      returned.kind !== 'returned' &&
      !(returned.kind === 'refused' && returned.reason === 'stale')
    )
      throw terminalHostError(new Error('Direct XF200 could not return its borrow.'));
  };
  const checkpoint = async (explicit: boolean) => {
    withView(assertTransactionCheckpointAllowed);
    let outcome = coordinator.checkpoint(
      owner,
      randomUUID(),
      explicit
        ? { kind: 'explicit', permitted: true }
        : { kind: 'native-automatic', decision: 'commit' },
    );
    while (outcome.kind === 'merge-conflict') {
      const conflict = outcome;
      outcome = await park(conflict, () =>
        coordinator.retryCheckpoint(owner, randomUUID(), conflict, (view) => {
          check(view);
          assertTransactionCheckpointAllowed(view);
          return true;
        }),
      );
    }
    if (outcome.kind === 'terminal' && outcome.receipt) onCommit();
    if (outcome.kind !== 'committed')
      throw terminalHostError(
        outcome.kind === 'terminal'
          ? (('cause' in outcome.fault ? outcome.fault.cause : undefined) ??
              new Error('Direct XF200 checkpoint failed.'))
          : new Error('Direct XF200 checkpoint refused.'),
      );
    onCommit();
    withView(() => {});
    return outcome.receipt;
  };
  let closing = false;
  const initialCode = operation === 'create' ? '11' : operation === 'update' ? '21' : '00';
  let dispatched = false;
  let validationRefusal = false;
  try {
    const { db, ctx } = coordinator.manual(owner, (view) => {
      unbind = ownership.bindView(view);
      check(view);
      assertTransactionCheckpointAllowed(view);
      pinned = view;
      const ctx = context(view, functionId);
      if (
        ctx.fn.type !== 'XF200' &&
        !(operation === 'read' && ['XF300', 'XF310'].includes(ctx.fn.type))
      )
        fail('この機能は単票編集ではありません。');
      if (operation !== 'read') assertMainWrite(view, ctx.document.id, ctx.table, 'XF200');
      if (operation === 'read' && ctx.fn.type !== 'XF200')
        headerReadKeys(ctx.fn, ctx.table, input.key!);
      return { db: view, ctx };
    });
    const receiver = new OwnerClose(
      ctx.fn.type,
      () => {
        closing = true;
      },
      { coordinator, owner },
    );
    projection = new RegisteredOfferProjection(coordinator, owner, ctx.document);
    const vm = (rules = directRecordRules(
      db,
      ctx.document,
      functionId,
      {
        ...input.key,
        INSTANCE_MODE: operation === 'create' ? 'ADD' : operation === 'update' ? 'EDIT' : 'INQ',
      },
      initialCode,
      receiver,
      projection,
      withView,
      ownership.notice ?? (() => {}),
    ));
    if (ownership.independent)
      vm.bindIndependentOperators(
        ownership.independent(
          () => owner,
          () => ownership.authorize(functionId),
        ),
        ownership.notice,
      );
    await vm.enableAsync(async ({ action, args }) => {
      withView(() => {});
      switch (action) {
        case 'commit':
          vm.preflightDirectRecordReturn();
          await checkpoint(true);
          return null;
        case 'rollback':
          rewind();
          return null;
        case 'cancel':
          if (args[0] !== '') break;
          closing = true;
          return initialCode === '00' ? '01' : initialCode;
        case 'status':
        case 'log':
          return null;
      }
      throw terminalHostError(new Error('Unported direct XF200 control: ' + action));
    });
    withView(() => {});
    const closeWithFault = (error: Error) => {
      rewind();
      vm.signalOwnerClose(receiver, { origin: 'native-catch', error });
    };
    const close = (): SyncRecordOutcome => {
      const { returnMap } = vm.snapshotMaps(true);
      validateReturnMap(returnMap, functionId);
      if (typeof returnMap.RETURN_CODE === 'string')
        ownership.onNativeClose?.(returnMap.RETURN_CODE);
      return { kind: 'closed', returnMap };
    };
    if (operation === 'read') {
      const ending: SyncReadEnding = {
        isClosed: () => closing,
        isClosing: () => closing,
        missing: () => {
          throw new RecordReadMiss();
        },
        onFault: closeWithFault,
      };
      let item: AppRecord | typeof NO_HEADER_ROW | undefined;
      try {
        dispatched = true;
        item = await runRuleStepsAsync(
          vm,
          ctx.fn.type === 'XF200'
            ? readApplicationRecordSteps(
                db,
                vm,
                ctx.document,
                ctx.table,
                ctx.fn,
                input.key!,
                ending,
              )
            : loadHeaderSteps(
                db,
                vm,
                ctx.document,
                ctx.table,
                ctx.fn,
                input.key!,
                'AR',
                {},
                ending,
              ),
        );
      } catch (error) {
        if (error instanceof RecordReadMiss) validationRefusal = true;
        if (!isOrdinaryScriptFault(error)) throw error;
        closeWithFault(error);
        return close();
      }
      // Native close suppresses the read payload; normal read never settles
      // the private suffix left by BR/AR, even after an explicit checkpoint.
      if (closing) {
        rewind();
        return close();
      }
      if (item === NO_HEADER_ROW) {
        validationRefusal = true;
        ending.missing('見出しレコードが見つかりません。');
        throw new RecordReadMiss();
      }
      if (!item) throw terminalHostError(new Error('Direct record read did not finish.'));
      return { kind: 'read', record: item };
    }
    let persisting = false;
    let rejected = false;
    let row: AppRecord | null;
    try {
      const prepared = await runRuleStepsAsync(
        vm,
        prepareWriteSteps(
          db,
          vm,
          ctx,
          operation,
          input,
          {},
          {},
          false,
          false,
          false,
          () => {
            dispatched = true;
            return () => {};
          },
          undefined,
          undefined,
          (error) => {
            if (!isOrdinaryScriptFault(error)) throw error;
            closeWithFault(error);
          },
        ),
      );
      persisting = true;
      row = await runRuleStepsAsync(
        vm,
        persistWriteSteps(
          db,
          vm,
          ctx.document,
          prepared,
          'unchecked',
          undefined,
          undefined,
          operation === 'create'
            ? {
                reserveNumbers: ownership.reserveNumbers,
                publish: (values) =>
                  vm.mergeReturnMap(
                    Object.fromEntries(
                      functionKeyFields(ctx.fn, ctx.table).map((key) => [key, values[key] ?? null]),
                    ),
                  ),
              }
            : undefined,
          (error) => {
            rejected = true;
            closeWithFault(error);
          },
        ),
      );
    } catch (error) {
      if (isOrdinaryScriptFault(error)) {
        closeWithFault(error);
        return close();
      }
      if (
        !persisting &&
        !isTerminalHostError(error) &&
        error instanceof StorageError &&
        [404, 409, 422].includes(error.status)
      ) {
        if (dispatched) rewind();
        if (closing) return close();
        validationRefusal = true;
        throw error;
      }
      throw terminalHostError(error);
    }
    if (closing) {
      if (!rejected) rewind();
      return close();
    }
    let current: AppRecord | null = null;
    if (row) {
      try {
        current = record(
          db,
          ctx.document,
          ctx.table,
          rawRecord(db, ctx.document, ctx.table, row.key),
        );
      } catch (error) {
        if (!(error instanceof RecordReadMiss)) throw terminalHostError(error);
      }
    }
    const returnMap = vm.preflightDirectRecordReturn();
    const receipt = await checkpoint(false);
    // Do not run guest code or validate an obsolete success slot after settlement.
    const code = operation === 'create' ? '10' : operation === 'update' ? '20' : '30';
    return {
      kind: 'action',
      value: { kind: 'written', record: current, returnMap: { ...returnMap, RETURN_CODE: code } },
      receipt,
    };
  } catch (error) {
    if (
      error !== retireDirectRecord &&
      (isTerminalHostError(error) || (dispatched && !validationRefusal)) &&
      coordinator.activeEpoch(owner)
    ) {
      const failure = coordinator.failOwner(owner, { kind: 'failed', cause: error });
      if (failure.kind === 'terminal' && failure.cleanup !== undefined)
        throw terminalHostError(
          new AggregateError([error, failure.cleanup], 'Direct XF200 fault cleanup failed.'),
        );
    }
    throw error;
  } finally {
    try {
      rules?.close();
    } finally {
      try {
        projection?.close();
      } finally {
        releaseView();
      }
    }
  }
}

type WriteContext = ReturnType<typeof context>;
export type PreparedWrite = {
  table: ModelTable;
  fn: ModelFunction;
  operation: 'create' | 'update' | 'delete';
  values: RecordValues;
  before: AppRecord | null;
  event: string;
  scope: RecordValues;
  scopeWrites: RecordValues;
};
function prepareWrite(...args: Parameters<typeof prepareWriteSteps>): PreparedWrite {
  return runRuleSteps(args[1], prepareWriteSteps(...args));
}
/** Script-free checks shared with private embedded-draft admission. */
function assertWriteAdmission(
  { table, fn }: Pick<WriteContext, 'table' | 'fn'>,
  operation: PreparedWrite['operation'],
  submitted: RecordValues,
  values: RecordValues,
  before: AppRecord | null,
  links: RecordValues,
  summary: boolean,
) {
  if (before && primaryKey(table).some((id) => values[id] !== before.values[id]))
    fail('登録済みの主キーは変更できません。');
  const binaryCompanions = byteaCompanionEdits(
    table,
    fn.fields,
    submitted,
    (field, item) =>
      item.visible &&
      !/(?:^|,)(?:HIDDEN|NO_EDIT|NON_EDITABLE)(?:,|$)/.test(item.options) &&
      !(
        operation === 'update' &&
        (['T', 'true'].includes(field.attributes.NoUpdate ?? '') ||
          primaryKey(table).includes(field.id))
      ),
  );
  for (const field of Object.keys(submitted)) {
    if (
      operation === 'create' &&
      table.fields.some(
        (item) =>
          item.id === field && (autoNumberId(item) || recordAutoDetailField(table) === item.id),
      )
    )
      continue;
    if (Object.hasOwn(links, field)) {
      if (
        comparableSqlValue(boundValue(table, field, submitted[field]!)) !==
        comparableSqlValue(boundValue(table, field, links[field]!))
      )
        fail('明細を別の見出しに移すことはできません。', field);
      continue;
    }
    const spec = fn.fields.find((item) => item.source === table.id + '.' + field);
    const definition = table.fields.find((item) => item.id === field);
    if (binaryCompanions.has(field)) continue;
    if (
      !spec ||
      !spec.visible ||
      definition?.virtual ||
      /(?:^|,)(?:NO_EDIT|NON_EDITABLE)(?:,|$)/.test(spec.options) ||
      (operation === 'update' && ['T', 'true'].includes(definition?.attributes.NoUpdate ?? ''))
    ) {
      if (!before || submitted[field] !== before.values[field])
        fail('この画面では変更できない項目です: ' + field, field);
    }
  }
  const event = operation === 'create' ? 'C' : operation === 'update' ? 'U' : 'D';
  for (const script of [...table.scripts, ...fn.scripts])
    if (
      hasRuleEvent(script, 'B' + event) &&
      ![
        '',
        'BR()',
        'AR()',
        ...(summary ? ['AS()'] : []),
        ...table.references.flatMap((ref) => [
          'BR(' + (ref.alias || ref.target) + ')',
          'AR(' + (ref.alias || ref.target) + ')',
        ]),
      ].includes(script.phase)
    )
      fail('このイベントの実行段階は未対応です: ' + script.phase);
}
function* prepareWriteSteps(
  db: DatabaseSync,
  rules: RuleExecution,
  ctx: WriteContext,
  operation: PreparedWrite['operation'],
  input: RecordWrite,
  scope: RecordValues = {},
  links: RecordValues = {},
  summary = false,
  retained = false,
  aggregateValidation = false,
  observeRuleBody?: () => () => void,
  onBeforeUpdateFault?: (error: unknown) => void,
  checkBeforeRollback?: AppRecord,
  onRetainedReferenceFault?: (error: unknown) => void,
  deferWriteKeys = false,
  projectRecordState?: <T>(work: () => T) => T,
): RuleSteps<PreparedWrite> {
  const { document, revision: definitionRevision, fn, table } = ctx;
  assertMainWrite(db, document.id, table, fn.type);
  if (operation === 'delete') preflightDeleteGraph(db, document, table);
  if (['T', 'true'].includes(table.attributes.NoUpdate ?? '')) fail('このテーブルは更新禁止です。');
  if (input.definitionRevision !== definitionRevision)
    throw new StorageError('実行中の定義が変更されています。最新の画面を開いてください。', 409);
  const before =
    operation !== 'create'
      ? (checkBeforeRollback ??
        record(db, document, table, rawRecord(db, document, table, input.key ?? {}, fn)))
      : null;
  if (before && input.revision !== before.revision)
    throw new StorageError(
      '別の画面でデータが変更されています。入力を保持したまま最新版を確認してください。',
      409,
    );
  let values =
    operation === 'delete'
      ? {
          ...before!.values,
          ...(retained ? localValues(table, scope) : {}),
          // XF310 stopCellEditing publishes approved edits to the removed row's map before BD.
          ...(retained && aggregateValidation ? input.values : {}),
        }
      : {
          ...before?.values,
          ...(retained ? localValues(table, scope) : {}),
          ...input.values,
          ...links,
        };
  assertWriteAdmission(ctx, operation, input.values, values, before, links, summary);
  const event = operation === 'create' ? 'C' : operation === 'update' ? 'U' : 'D';
  const scopeWrites: RecordValues = {};
  if (retained && fn.type === 'XF310') {
    const header = document.tables.find(
      (item) => item.id === document.functions.find((item) => item.id === fn.id)?.table,
    );
    const isDetail = !!header && header.id !== table.id;
    // Reset every physical detail column (XF310:6803–6811), even when all header
    // names have independent detail namesakes. Only genuinely shared header cells
    // keep their diagnostics/editability; header validation must not reset them.
    const except = isDetail ? rules.sharedHeaderSources(scope) : [];
    rules.clearErrors(scope, except);
    if (isDetail) rules.resetEditable(scope, except);
  }
  const phaseFailures = new Map<string, string>();
  const ownedAliases = new Set([
    table.id,
    ...table.references.map((ref) => ref.alias || ref.target),
  ]);
  const retainPhaseFailures = (current: RecordValues) => {
    if (!aggregateValidation && fn.type !== 'XF200') return;
    // XF200:1331–1389/4436–4456 and XF310 count final errors after each
    // complete script group, not just after AR(). Same-phase clearing remains
    // valid; a later group cannot erase an earlier veto on this attempt.
    // Detail groups count their own columns, never the shared header cells.
    const states = () => offeredStates(rules, current);
    for (const [source, state] of Object.entries(
      projectRecordState ? projectRecordState(states) : states(),
    ))
      if (ownedAliases.has(source.split('.')[0]!) && state.invalid && !phaseFailures.has(source))
        phaseFailures.set(source, state.error || '入力を確認してください。');
  };
  try {
    scope = yield* referenceSteps(
      db,
      rules,
      document,
      table,
      values,
      fn,
      scope,
      'B' + event,
      before?.values,
      scopeWrites,
      retained || onRetainedReferenceFault ? scope : undefined,
      before && !retained ? references(db, rules, document, table, before.values) : undefined,
      retained,
      !aggregateValidation,
      undefined,
      Object.keys(input.values).map((field) => table.id + '.' + field),
      true,
      retainPhaseFailures,
      [],
      // XF310 removeRow fetches BD references with toBeChecked=false (:2176).
      // Script phase vetoes still accumulate; only missing-reference checks differ.
      fn.type === 'XF200' || (aggregateValidation && operation !== 'delete'),
      false,
      observeRuleBody,
    );
  } catch (error) {
    if (onRetainedReferenceFault) {
      // XF310:6792–6818 copies the live columns after the helper returns,
      // including partial edits from a failing NEW row's BC reference phase.
      onRetainedReferenceFault(error);
      const seeded = { ...scope };
      rules.collectAfterScriptError(table, values, scope);
      for (const [source, value] of Object.entries(scope))
        if (value !== seeded[source]) scopeWrites[source] = value;
    } else {
      if (operation !== 'update' || !onBeforeUpdateFault) throw error;
      onBeforeUpdateFault(error);
      Object.assign(
        scope,
        Object.fromEntries(
          Object.entries(values).map(([id, value]) => [table.id + '.' + id, value]),
        ),
      );
    }
  }
  for (const [source, message] of phaseFailures) rules.setFieldError(scope, source, message);
  // Aggregate validation has a separate summary boundary. XF200 must refuse
  // before CHECK/persistence even if AR() cleared every current field error.
  if (fn.type === 'XF200') {
    const validate = () => rules.assertValid(scope, table);
    if (projectRecordState) projectRecordState(validate);
    else validate();
  }
  values = Object.fromEntries(
    table.fields.map((field) => [field.id, scope[table.id + '.' + field.id] ?? null]),
  );
  if (operation !== 'delete' && !aggregateValidation) {
    const auto =
      operation === 'create'
        ? table.fields
            .filter(
              (field) =>
                !field.virtual &&
                (autoNumberId(field) || recordAutoDetailField(table) === field.id),
            )
            .map((field) => field.id)
        : [];
    values = { ...values, ...normalized(table, values, auto) };
    validateFieldChoices(db, document, table, values, auto, retained && fn.type === 'XF200');
    validateReferences(db, document, table, { ...scope, ...values });
    if (!aggregateValidation) validateUniqueKeys(db, document, table, values, before?.values, auto);
  } else if (operation === 'delete') {
    validateReferences(db, document, table, { ...scope, ...values });
    guardDelete(db, document, table, values);
  }
  const prepared = { table, fn, operation, values, before, event, scope, scopeWrites };
  if (!deferWriteKeys) assertWriteKeys(prepared, links);
  return prepared;
}
function assertWriteKeys(
  prepared: PreparedWrite,
  links: RecordValues = {},
  rejectKeyChange: typeof fail = fail,
) {
  const { table, before, values, fn } = prepared;
  const protectedKeys = ['XF200', 'XF110'].includes(fn.type)
    ? [...new Set([...primaryKey(table), ...functionKeyFields(fn, table)])]
    : primaryKey(table);
  if (
    before &&
    protectedKeys.some(
      (id) =>
        comparableSqlValue(boundValue(table, id, values[id] ?? null)) !==
        comparableSqlValue(boundValue(table, id, before.values[id] ?? null)),
    )
  )
    rejectKeyChange('ルールで登録済みの主キーを変更することはできません。');
  for (const [id, value] of Object.entries(links))
    if (
      comparableSqlValue(boundValue(table, id, values[id] ?? null)) !==
      comparableSqlValue(boundValue(table, id, value))
    )
      rejectKeyChange('ルールで明細の所属を変更することはできません。');
}
function persistedAggregateRow(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  key: RecordValues,
) {
  try {
    return record(db, document, table, rawRecord(db, document, table, key));
  } catch (error) {
    if (!(error instanceof StorageError) || error.status !== 404) throw error;
  }
}

function persistWrite(...args: Parameters<typeof persistWriteSteps>): AppRecord | null {
  return runRuleSteps(args[1], persistWriteSteps(...args));
}
/** A generated XF310 write reached SQLite and failed, rather than rejecting editable input. */
export class AggregateStorageWriteError extends StorageError {
  constructor(cause: Error) {
    super('一括編集の保存に失敗しました: ' + cause.message, 422);
    this.cause = cause;
  }
}

function generatedInsertValues(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  type: ModelFunction['type'],
  values: RecordValues,
  assignGenerated?: (generated: RecordValues) => RecordValues,
  reserveNumbers?: () => RecordValues,
): RecordValues {
  const detailNumber = recordAutoDetailField(table);
  const generated = {
    ...(reserveNumbers
      ? reserveNumbers()
      : automaticNumbers(
          db,
          document,
          type === 'XF310' && detailNumber
            ? { ...table, fields: table.fields.filter((field) => field.id !== detailNumber) }
            : table,
        )),
    // XF310 assigned its native number before BC; never replace a rule-visible key at INSERT.
    ...(type === 'XF310' && detailNumber
      ? { [detailNumber]: values[detailNumber] ?? null }
      : automaticDetailNumber(db, document, table, values)),
  };
  return assignGenerated ? assignGenerated(generated) : generated;
}

function generatedWriteTarget(db: DatabaseSync, document: ModelDocument, table: ModelTable) {
  const physical = quote(physicalTable(db, document.id, table.id));
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  const counterExists =
    counter !== '*NONE' &&
    db
      .prepare('PRAGMA table_info(' + physical + ')')
      .all()
      .some((column) => column.name === counter);
  return { physical, counter, counterExists };
}

class GeneratedUpdateCounterError extends StorageError {
  constructor() {
    super('更新カウンターがNULLまたは上限に達しているため更新できません。', 422);
  }
}

/** Only the generated statement. Metadata and after-rules belong to real persistence,
 * not the disposable constraint probe. Both lanes use the same SQL bindings. */
function dispatchGeneratedWrite(
  db: DatabaseSync,
  document: ModelDocument,
  { table, operation, before }: Pick<PreparedWrite, 'table' | 'operation' | 'before'>,
  values: RecordValues,
  fields: readonly ModelField[],
  { physical, counter, counterExists }: ReturnType<typeof generatedWriteTarget>,
) {
  if (operation === 'create') {
    const extra = counterExists && !fields.some((field) => field.id === counter) ? [counter] : [];
    return db
      .prepare(
        'INSERT INTO ' +
          physical +
          ' (' +
          [...fields.map((field) => field.id), ...extra].map(quote).join(', ') +
          ') VALUES (' +
          [...fields, ...extra].map(() => '?').join(', ') +
          ')',
      )
      .run(
        ...fields.map((field) => boundNativeValue(table, field.id, values[field.id]!)),
        ...extra.map(() => 0),
      ).changes;
  }
  const condition = keyCondition(table, before!.key);
  if (operation === 'delete')
    return db
      .prepare('DELETE FROM ' + physical + ' WHERE ' + condition.sql)
      .run(...condition.params).changes;
  if (counterExists) {
    const raw = rawRecord(db, document, table, before!.key);
    if (raw[counter] == null || BigInt(raw[counter] as bigint) >= 2147483647n)
      throw new GeneratedUpdateCounterError();
  }
  const updateFields = fields.filter(
    (field) => !primaryKey(table).includes(field.id) && field.id !== counter,
  );
  const assignments = updateFields.map((field) => quote(field.id) + ' = ?');
  if (counterExists) assignments.push(quote(counter) + ' = ' + quote(counter) + ' + 1');
  if (assignments.length)
    return db
      .prepare('UPDATE ' + physical + ' SET ' + assignments.join(', ') + ' WHERE ' + condition.sql)
      .run(
        ...updateFields.map((field) => boundNativeValue(table, field.id, values[field.id]!)),
        ...condition.params,
      ).changes;
  return 0;
}

function isGeneratedConstraint(error: unknown): error is Error {
  return (
    error instanceof Error &&
    'errcode' in error &&
    typeof error.errcode === 'number' &&
    (error.errcode & 0xff) === 19
  );
}

function* persistWriteSteps(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  prepared: PreparedWrite,
  afterRule: 'checked' | 'unchecked' | 'deferred' = 'checked',
  onConstraint?: (error: Error) => void,
  rewound?: { current: AppRecord | undefined },
  insertEvents?: {
    reserveNumbers?: () => RecordValues;
    assignGenerated?: (generated: RecordValues) => RecordValues;
    publish: (values: RecordValues) => void;
  },
  onRetainedRejection?: (error: Error) => void,
): RuleSteps<AppRecord | null> {
  const { table, fn, operation, before, event, scope } = prepared;
  assertMainWrite(db, document.id, table, fn.type);
  if (onRetainedRejection && operation === 'delete') assertRetainedTableUpdate(table);
  const live = before
    ? rewound || onRetainedRejection
      ? persistedAggregateRow(db, document, table, before.key)
      : record(db, document, table, rawRecord(db, document, table, before.key))
    : undefined;
  const expected = rewound ? rewound.current : before;
  if (live?.revision !== expected?.revision) {
    // A phase can rewind an offered row or change its version. Treat it as
    // a generated count mismatch, never reopen the newer row for this write.
    if (onRetainedRejection) {
      onRetainedRejection(new Error('更新または削除する行が変更されています。'));
      return null;
    }
    throw new StorageError(
      '子の処理でレコードが変更されています。最新の内容を開き直してください。',
      409,
    );
  }
  if (before && !live && onConstraint) {
    onConstraint(new Error('更新対象が取引の取消で失われました。'));
    return null;
  }
  const fields = table.fields.filter((field) => !field.virtual);
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  if (operation !== 'delete')
    rules.assertNativeWriteValues(
      scope,
      table,
      fields
        .filter(
          (field) =>
            operation === 'create' ||
            (!primaryKey(table).includes(field.id) && field.id !== counter),
        )
        .map((field) => field.id),
    );
  let values = prepared.values;
  if (operation === 'update') {
    // Revalidate summary-republished values without replacing native sentinels.
    // AU receives these same values; SQL conversion belongs only to parameters.
    values = { ...values, ...normalized(table, values) };
    prepared.values = values;
  }
  if (operation === 'create') {
    const generated = generatedInsertValues(
      db,
      document,
      table,
      fn.type,
      values,
      insertEvents?.assignGenerated,
      insertEvents?.reserveNumbers,
    );
    values = { ...values, ...generated };
    values = { ...values, ...normalized(table, values) };
    // Direct writes only publish their SQL carriers; the retained form has
    // live components and supplies the generated-value setter as well.
    validateFieldChoices(db, document, table, values, [], !!insertEvents?.assignGenerated);
    validateReferences(db, document, table, { ...scope, ...values });
    // Retained XF310 already checked the whole draft. A collision introduced
    // by generation or an earlier after-rule belongs to the actual INSERT
    // count branch (PK/SK constraints), not the editable validation branch.
    if (!onRetainedRejection) validateUniqueKeys(db, document, table, values);
    prepared.values = values;
    for (const [id, value] of Object.entries(generated)) scope[table.id + '.' + id] = value;
  }
  const key = Object.fromEntries(primaryKey(table).map((id) => [id, values[id]!])) as RecordValues;
  const target = generatedWriteTarget(db, document, table);
  if (operation === 'create') insertEvents?.publish(values);
  let changes: number | bigint;
  try {
    changes = dispatchGeneratedWrite(
      db,
      document,
      { table, operation, before },
      values,
      fields,
      target,
    );
  } catch (error) {
    // Match SQLite's constraint result class, not guest/trigger message text.
    if (onRetainedRejection && (isTerminalHostError(error) || !db.isTransaction))
      throw terminalHostError(error);
    const reject = onRetainedRejection ?? onConstraint;
    if (
      reject &&
      (isGeneratedConstraint(error) ||
        (fn.type === 'XF200' &&
          onRetainedRejection &&
          error instanceof GeneratedUpdateCounterError))
    ) {
      reject(error);
      return null;
    }
    if (onRetainedRejection) throw terminalHostError(error);
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ERR_SQLITE_ERROR' &&
      fn.type === 'XF310'
    )
      throw new AggregateStorageWriteError(error);
    if (error instanceof Error && /constraint/i.test(error.message))
      fail('キーの重複、必須項目、参照制約を確認してください。');
    throw error;
  }
  if (onRetainedRejection && Number(changes) !== 1) {
    onRetainedRejection(new Error('処理された件数が1件ではありません。'));
    return null;
  }
  const keyText = JSON.stringify(
    primaryKey(table).map((id) =>
      table.fields.find((field) => field.id === id)?.type === 'CHAR'
        ? values[id] == null
          ? null
          : unpadChar(values[id])
        : (values[id] ?? null),
    ),
  );
  db.prepare(
    'INSERT INTO xtea_app_versions VALUES (?, ?, ?, ?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
  ).run(document.id, table.id, keyText, randomUUID());
  const after =
    operation === 'delete'
      ? null
      : record(db, document, table, rawRecord(db, document, table, key));
  db.prepare('INSERT INTO xtea_app_history VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    randomUUID(),
    document.id,
    fn.id,
    operation,
    new Date().toISOString(),
    expected ? JSON.stringify(expected) : null,
    after ? JSON.stringify(after) : null,
  );
  // After-events can suspend or commit. Publish the write's revision and audit before
  // entering them so a child's commit cannot leave an unaudited parent write.
  if (afterRule !== 'deferred')
    yield [
      table,
      fn,
      values,
      'A' + event,
      '',
      before?.values,
      scope,
      undefined,
      afterRule === 'checked',
    ];
  return after;
}
// SubList:716+: only references whose fields are on the batch panel or used by
// batch scripts are read. Preparation and BC share the same hidden-field plan.
export function batchReferenceTable(document: ModelDocument, table: ModelTable, fn: ModelFunction) {
  const required = new Set((fn.batchFields ?? []).map((field) => field.source));
  const identifiers = new Set(
    table.scripts
      .filter(
        (script) =>
          script.attributes.Hold !== 'T' &&
          (hasRuleEvent(script, 'BC') || hasRuleEvent(script, 'AC')),
      )
      .flatMap((script) => [...scriptIdentifiers(script.text)]),
  );
  for (const reference of table.references) {
    const alias = reference.alias || reference.target;
    for (const field of document.tables.find((item) => item.id === reference.target)?.fields ??
      []) {
      const binding = alias + '_' + field.id;
      if (identifiers.has(binding)) required.add(alias + '.' + field.id);
    }
  }
  const orderedReferences = nativeReferenceOrder(table.references);
  const active = new Set<string>();
  for (const reference of [...orderedReferences].reverse()) {
    if (
      [...required].some((source) => source.startsWith((reference.alias || reference.target) + '.'))
    ) {
      active.add(reference.id);
      reference.fields.forEach((field) =>
        required.add(field.includes('.') ? field : table.id + '.' + field),
      );
    }
  }
  return {
    ...table,
    references: orderedReferences.filter((reference) => active.has(reference.id)),
  };
}

/** SubList:531–543 constructs batch objects before any detail BU; no BC/read/write here. */
export function applicationPrepareBatchFields(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  scope: RecordValues,
) {
  const sources = [
    ...table.fields.map((field) => table.id + '.' + field.id),
    ...batchReferenceTable(document, table, fn).references.flatMap((reference) =>
      referenceScopeFields(db, document, table, reference).map(
        (field) => (reference.alias || reference.target) + '.' + field.id,
      ),
    ),
  ];
  for (const source of sources) if (!Object.hasOwn(scope, source)) scope[source] = null;
  rules.setBatchFieldScope(scope);
  rules.initialize(table, localValues(table, scope), scope);
}

/** R11 adapters reuse the common reference stages, typed persistence, versions and audit.
 * Callers own the shared transaction; insertion deliberately defers AC until all details update. */
export async function applicationBatchReferences(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  scope: RecordValues,
  check: boolean,
) {
  rules.setBatchFieldScope(scope);
  const screen = {
    ...fn,
    type: 'XF200',
    table: table.id,
    fields: fn.batchFields ?? [],
    scripts: [],
  };
  const referenceTable = batchReferenceTable(document, table, fn);
  const unsupported = unsupportedRulePhase(table.scripts, 'BC', [
    '',
    'BR()',
    'AR()',
    ...table.references.flatMap((ref) => [
      'BR(' + (ref.alias || ref.target) + ')',
      'AR(' + (ref.alias || ref.target) + ')',
    ]),
  ]);
  if (unsupported !== undefined) fail('このイベントの実行段階は未対応です: ' + unsupported);
  // SubList:1056–1095 accumulates errors after each BC phase. Later
  // clearing may fix redisplay, but cannot approve this CHECK/UPDATE attempt.
  const failures = new Map<string, string>();
  const retainFailures = () => {
    if (!check) return;
    for (const [source, state] of Object.entries(offeredStates(rules, scope)))
      if (state.invalid && !failures.has(source))
        failures.set(source, state.error || '入力を確認してください。');
  };
  const result = await runRuleStepsAsync(
    rules,
    referenceSteps(
      db,
      rules,
      document,
      referenceTable,
      localValues(table, scope),
      screen,
      scope,
      'BC',
      undefined,
      undefined,
      scope,
      undefined,
      false,
      check,
      undefined,
      [],
      false,
      retainFailures,
    ),
  );
  for (const [source, message] of failures) rules.setFieldError(scope, source, message);
  if (check) rules.assertValid(scope, table);
  return result;
}
export async function applicationBatchInsert(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  scope: RecordValues,
  reserveNumbers?: () => RecordValues,
) {
  const values = localValues(table, scope);
  return runRuleStepsAsync(
    rules,
    persistWriteSteps(
      db,
      rules,
      document,
      {
        table,
        fn,
        operation: 'create',
        values,
        before: null,
        event: 'C',
        scope,
        scopeWrites: {},
      },
      'deferred',
      undefined,
      undefined,
      reserveNumbers ? { reserveNumbers, publish: () => {} } : undefined,
    ),
  );
}

function aggregateContext(db: DatabaseSync, functionId: string) {
  const ctx = context(db, functionId);
  if (ctx.fn.type !== 'XF310' || ctx.fn.details.length !== 1)
    fail('一括編集にはXF310と1つの明細定義が必要です。');
  return detailContext(db, functionId, ctx.fn.details[0]!.id);
}
function localValues(table: ModelTable, qualified: RecordValues): RecordValues {
  return Object.fromEntries(
    table.fields.map((field) => [field.id, qualified[table.id + '.' + field.id] ?? null]),
  );
}
function runScopedRule(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  values: RecordValues,
  event: string,
  phase: string,
) {
  const output = rules.evaluate(
    table,
    fn,
    localValues(table, values),
    event,
    phase,
    undefined,
    values,
  );
  for (const [key, value] of Object.entries(output)) values[table.id + '.' + key] = value;
}
/** A file chooser may update its configured hidden companion, but only when
 * the same request includes an editable BYTEA field. No arbitrary hidden-field
 * write, path or protected binary control is authorized by this exception. */
function byteaCompanionEdits(
  table: ModelTable,
  fields: ScreenField[],
  values: RecordValues,
  permitted: (field: ModelTable['fields'][number], item: ScreenField) => boolean,
): Set<string> {
  const result = new Set<string>();
  for (const field of table.fields) {
    const id = field.type === 'BYTEA' ? field.attributes.ByteaTypeField : undefined;
    const item = fields.find((screen) => screen.source === table.id + '.' + field.id);
    if (
      !id ||
      id === field.id ||
      !item ||
      !Object.hasOwn(values, field.id) ||
      !Object.hasOwn(values, id) ||
      !table.fields.some((candidate) => candidate.id === id && !candidate.virtual) ||
      !permitted(field, item)
    )
      continue;
    // A separately editable companion is an ordinary field, not a hidden
    // chooser write. In particular it may legitimately be non-empty when the
    // binary value is NULL (or serve other application references).
    const companion = table.fields.find((candidate) => candidate.id === id)!;
    const companionControl = fields.find((screen) => screen.source === table.id + '.' + id);
    if (companionControl && permitted(companion, companionControl)) continue;
    const type = values[id];
    if (
      typeof type !== 'string' ||
      !validByteaExtension(type) ||
      (values[field.id] === null && type !== '')
    )
      fail('BYTEA型項目を確認してください: ' + id, id);
    result.add(id);
  }
  return result;
}
function assertOfferedFields(
  table: ModelTable,
  fields: ScreenField[],
  offered: AppRecord,
  values: RecordValues,
) {
  const companions = byteaCompanionEdits(table, fields, values, (field, item) => {
    const state = offered.fieldStates?.[item.source];
    return (
      item.visible &&
      !/(?:^|,)(?:HIDDEN|NO_EDIT|NON_EDITABLE)(?:,|$)/.test(item.options) &&
      field.attributes.NoUpdate !== 'T' &&
      !primaryKey(table).includes(field.id) &&
      (!state || (state.editable && state.enabled))
    );
  });
  for (const [id, value] of Object.entries(values)) {
    const field = table.fields.find((candidate) => candidate.id === id);
    if (!field || field.virtual) continue;
    const source = table.id + '.' + id;
    if (value === offered.values[source] || companions.has(id)) continue;
    const screen = fields.find((item) => item.source === source);
    if (
      !screen?.visible ||
      /(?:^|,)(?:NO_EDIT|NON_EDITABLE)(?:,|$)/.test(screen.options) ||
      field.attributes.NoUpdate === 'T' ||
      primaryKey(table).includes(id)
    )
      fail('変更できない項目です: ' + source, source);
    const state = offered.fieldStates?.[source];
    if (state && (!state.editable || !state.enabled))
      fail('変更できない項目です: ' + source, source);
    if (
      state?.valueList?.length &&
      !(field.nullable && (value == null || value === '')) &&
      !state.valueList.some(
        (candidate) => normalizeFieldValue(field, candidate) === normalizeFieldValue(field, value),
      )
    )
      fail('候補から選択してください。', source);
  }
}
function assertNewRowInput(
  table: ModelTable,
  fields: ScreenField[],
  values: RecordValues,
  links: RecordValues,
  states?: Record<string, AppFieldState>,
  offered?: RecordValues,
) {
  const companions = byteaCompanionEdits(table, fields, values, (field, item) => {
    const state = states?.[item.source];
    return (
      item.visible &&
      !/(?:^|,)(?:HIDDEN|NO_EDIT|NON_EDITABLE)(?:,|$)/.test(item.options) &&
      field.attributes.NoUpdate !== 'T' &&
      !autoNumberId(field) &&
      !Object.hasOwn(links, field.id) &&
      (!state || (state.enabled && (state.editable || primaryKey(table).includes(field.id))))
    );
  });
  for (const [id, value] of Object.entries(values)) {
    const field = table.fields.find((candidate) => candidate.id === id);
    if (!field || field.virtual) continue;
    if (Object.hasOwn(links, id)) {
      if (
        comparableSqlValue(boundValue(table, id, value)) !==
        comparableSqlValue(boundValue(table, id, links[id] ?? null))
      )
        fail('明細を別の見出しに移すことはできません。', id);
      continue;
    }
    if (companions.has(id)) continue;
    const source = table.id + '.' + id;
    // A server-computed, disabled BC default is a valid unchanged new-row value.
    // Initial previews cannot seed this exception: they pass the static guard first.
    if (offered) {
      const previous = offered[source] ?? null;
      if (
        value === previous ||
        (value != null &&
          previous != null &&
          normalizeFieldValue(field, value) === normalizeFieldValue(field, previous))
      )
        continue;
    }
    const screen = fields.find((item) => item.source === source);
    if (
      !screen?.visible ||
      /(?:^|,)(?:NO_EDIT|NON_EDITABLE)(?:,|$)/.test(screen.options) ||
      field.attributes.NoUpdate === 'T' ||
      !!autoNumberId(field) ||
      (recordAutoDetailField(table) === id && value != null) ||
      (states?.[source] &&
        (!states[source]!.enabled ||
          (!primaryKey(table).includes(id) && !states[source]!.editable)))
    )
      fail('変更できない項目です: ' + source, source);
  }
}
function assertRuleChoices(
  table: ModelTable,
  rules: RuleExecution,
  scope: RecordValues,
  values: RecordValues,
) {
  const states = rules.states(scope);
  for (const field of table.fields.filter((item) => !item.virtual)) {
    const source = table.id + '.' + field.id;
    const list = states[source.replace('.', '_')]?.valueList;
    if (!list?.length) continue;
    const value = normalizeNativeFieldValue(field, values[field.id] ?? null);
    if (
      !(field.nullable && (value === null || value === '')) &&
      !list.some((choice) => normalizeFieldValue(field, choice) === value)
    )
      fail('候補から選択してください。', source);
  }
}
type NativeAggregateLoad = Readonly<{
  isClosing: () => boolean;
  onFault: (error: RuleScriptError) => void;
}>;
type AggregateLoadArgs = [
  db: DatabaseSync,
  rules: RuleExecution,
  functionId: string,
  key: RecordValues,
  retainedHeader?: RecordValues,
  isClosing?: () => boolean,
];
function loadAggregate(...args: AggregateLoadArgs): AppAggregate {
  return runRuleSteps(args[1], loadAggregateSteps(...args));
}
export function loadAggregateAsync(...args: AggregateLoadArgs) {
  return runRuleStepsAsync(args[1], loadAggregateSteps(...args));
}
/** Private load-only boundary. Missing is a normal ending of the generated
 * header SELECT, not a catch for any 404 thrown by the definition or rules. */
export async function loadBorrowedAggregateAsync(
  db: DatabaseSync,
  rules: RuleExecution,
  functionId: string,
  key: RecordValues,
  native: NativeAggregateLoad,
  retainedHeader?: RecordValues,
) {
  const result = await runRuleStepsAsync(
    rules,
    loadAggregateSteps(db, rules, functionId, key, retainedHeader, undefined, native),
  );
  if (result === NO_HEADER_ROW) return { kind: 'not-found' } as const;
  if (!result) return { kind: 'closed' } as const;
  return { kind: 'loaded', snapshot: result } as const;
}
const emptyAggregateDetailScopes = new WeakMap<RuleExecution, RecordValues>();
/** Header summary/after scripts keep the final detail scope active (XF310:1579/1644/1744).
 * Empty collections still expose initialized detail/reference objects, without row events. */
function aggregateHeaderScope(
  db: DatabaseSync,
  rules: RuleExecution,
  document: ModelDocument,
  table: ModelTable,
  headerValues: RecordValues,
  detailScope?: RecordValues,
  initializeEmpty = true,
): RecordValues {
  if (detailScope) return detailScope;
  // Script-free header phases must not activate new globals/accessors. Construct
  // an empty detail context only for a rule that actually requests that context.
  if (!initializeEmpty) return headerValues;
  const previous = emptyAggregateDetailScopes.get(rules);
  if (previous) return previous;
  const scope: RecordValues = { ...headerValues };
  for (const field of table.fields) scope[table.id + '.' + field.id] = null;
  for (const reference of table.references)
    for (const field of referenceScopeFields(db, document, table, reference))
      scope[(reference.alias || reference.target) + '.' + field.id] = null;
  rules.initialize(table, localValues(table, scope), scope);
  emptyAggregateDetailScopes.set(rules, scope);
  return scope;
}
const incompleteAggregateReads = new WeakSet<AppAggregate>();

function loadAggregateSteps(...args: AggregateLoadArgs): RuleSteps<AppAggregate>;
function loadAggregateSteps(
  ...args: [...AggregateLoadArgs, native: NativeAggregateLoad]
): RuleSteps<AppAggregate | typeof NO_HEADER_ROW | undefined>;
function* loadAggregateSteps(
  db: DatabaseSync,
  rules: RuleExecution,
  functionId: string,
  key: RecordValues,
  retainedHeader?: RecordValues,
  isClosing?: () => boolean,
  native?: NativeAggregateLoad,
): RuleSteps<AppAggregate | typeof NO_HEADER_ROW | undefined> {
  const ctx = aggregateContext(db, functionId);
  const { document, revision, fn, headerTable, detail } = ctx;
  const failuresBeforeRead = rules.generatedReadFailures;
  rules.beginAggregateRead(); // Reload with no rows must not reuse a previous collection's tail.
  // The function owns its header fields regardless of whether HeaderKeyFields is
  // the PK. Transfer identity before BR, without exposing prior/fetched values.
  const headerScope: RecordValues = {};
  if (retainedHeader) rules.transferScope(retainedHeader, headerScope);
  // XF310:784–803,1167–1185 initializes every non-key header field before BR,
  // not just the primary table. Reset values through the shared read adapter so
  // retained reference objects keep their identity/state and typed NULL sentinels.
  initializeReferenceFields(db, document, headerTable, headerScope);
  rules.initialize(headerTable, key, headerScope);
  let header: AppRecord | typeof NO_HEADER_ROW;
  try {
    header = yield* loadHeaderSteps(
      db,
      rules,
      document,
      headerTable,
      fn,
      key,
      'AR,BU',
      headerScope,
      native,
    );
  } catch (error) {
    if (!native || !isOrdinaryScriptFault(error)) throw error;
    native.onFault(error);
    return;
  }

  // XF310:1220–1227: an entered key with no row closes 01 without rewinding.
  if (header === NO_HEADER_ROW) return header;
  // XF310.execute:468–476 checks isClosing after the header fetch and
  // before reading detail rows or running header AS.
  if (native?.isClosing()) return;
  if (isClosing?.())
    return { header, rows: [], detailId: detail.id, definitionRevision: revision, revision: '' };
  try {
    return yield* loadAggregateDetails(db, rules, ctx, header, failuresBeforeRead, native);
  } catch (error) {
    // XF310.java:1591–1594: the outer BR/summary catch exits the detail
    // list. Unlike a caught per-row reference failure, it cannot resume it.
    if (!native || !isOrdinaryScriptFault(error)) throw error;
    native.onFault(error);
  }
}

function* loadAggregateDetails(
  db: DatabaseSync,
  rules: RuleExecution,
  { document, revision, fn, table, headerTable, detail }: ReturnType<typeof aggregateContext>,
  header: AppRecord,
  failuresBeforeRead: number,
  native?: NativeAggregateLoad,
): RuleSteps<AppAggregate | undefined> {
  const scoped = detailFunction(fn, detail);
  const prequeryBr = detailPrequeryBr(table, scoped, detail);
  if (prequeryBr)
    yield [table, scoped, {}, 'BR', '', undefined, { ...header.values }, undefined, true, 'QUERY'];
  let finalRead: AppRecord | undefined;
  let finalLiveScope: RecordValues | undefined;
  const rows = (yield* listRecordSteps(
    db,
    rules,
    document,
    table,
    scoped,
    {},
    detailCondition(headerTable, table, detail, header.values),
    header.values,
    false,
    1000,
    false,
    'AR,BU',
    (lastRow, liveScope) => {
      finalRead = lastRow;
      finalLiveScope = liveScope;
    },
    false,
    undefined,
    native && { scope: {}, onReferenceFault: native.onFault },
  )).records;
  const summaryScope = aggregateHeaderScope(
    db,
    rules,
    document,
    table,
    header.values,
    (native ? finalLiveScope : undefined) ?? finalRead?.values,
    [...headerTable.scripts, ...fn.scripts].some((script) =>
      matchesRuleEvent(script, 'AR,BU', 'AS()'),
    ),
  );
  const summarized = yield [
    headerTable,
    fn,
    localValues(headerTable, header.values),
    'AR,BU',
    'AS()',
    undefined,
    summaryScope,
    undefined,
    false,
  ];
  // A close inside the detail traversal doesn't skip the summary, but it
  // does suppress offers and add-on-open (XF310.java:529–545).
  if (native?.isClosing()) return;
  if (finalRead) finalRead.fieldStates = offeredStates(rules, summaryScope);
  for (const [id, value] of Object.entries(summarized))
    header.values[headerTable.id + '.' + id] = value;
  header.fieldStates = offeredStates(rules, header.values);
  const snapshot = {
    header,
    rows,
    detailId: detail.id,
    definitionRevision: revision,
    revision: createHash('sha256')
      .update(
        JSON.stringify([
          revision,
          fn.id,
          detail.id,
          header.revision,
          rows.map((row) => [row.key, row.revision]),
        ]),
      )
      .digest('hex'),
  };
  if (rules.generatedReadFailures !== failuresBeforeRead) incompleteAggregateReads.add(snapshot);
  return snapshot;
}
export function applicationAggregate(db: DatabaseSync, functionId: string, key: RecordValues) {
  return transaction(db, () => {
    const { document, fn } = context(db, functionId);
    return withRules(db, document, fn, (rules) => loadAggregate(db, rules, functionId, key));
  });
}
type SyncReadQuery = Omit<RuntimeQuery, 'pagedRead' | 'readSnapshot' | 'more' | 'remember'>;
export type ApplicationSyncRead =
  | { kind: 'picker'; functionId: string; query: SyncReadQuery }
  | { kind: 'record' | 'aggregate'; functionId: string; key: RecordValues }
  | {
      kind: 'detail';
      functionId: string;
      detailId: string;
      key: RecordValues;
      query: SyncReadQuery;
    }
  | { kind: 'batch'; functionId: string; offers: readonly Pick<AppRecord, 'key' | 'revision'>[] };
type SyncReadValues = {
  picker: AppPage;
  detail: AppPage;
  record: AppRecord;
  aggregate: AppAggregate;
  batch: AppRecord[];
};
export type ApplicationSyncReadValue<R extends ApplicationSyncRead> = SyncReadValues[R['kind']];

/** The private sync entry checks closed/missing at the actual reader. Do not
 * wrap the public transaction(), or publish a partial row as ordinary data. */
export function applicationSyncRead<R extends ApplicationSyncRead>(
  ownership: SyncReadOwner,
  request: R,
): SyncReadResult<ApplicationSyncReadValue<R>>;
export function applicationSyncRead(
  ownership: SyncReadOwner,
  request: ApplicationSyncRead,
): SyncReadResult<AppPage | AppRecord | AppAggregate | AppRecord[]> {
  return withOwnedReadRules(
    ownership,
    request.functionId,
    request.kind === 'batch',
    () => ('key' in request ? request.key : {}),
    (db) => {
      const ctx = context(db, request.functionId);
      const { document, fn, table } = ctx;
      if ('query' in request) {
        const query = request.query;
        if (
          'readSnapshot' in query ||
          'pagedRead' in query ||
          'more' in query ||
          'remember' in query
        )
          throw new StorageError('同期読取に保持済み一覧の操作は指定できません。', 422);
      }
      let detail: ReturnType<typeof detailContext> | undefined;
      switch (request.kind) {
        case 'picker':
          compileQuery(db, document, table, fn, request.query);
          break;
        case 'record':
          if (fn.type !== 'XF200') headerReadKeys(fn, table, request.key);
          break;
        case 'detail':
          detail = detailContext(db, fn.id, request.detailId);
          headerReadKeys(fn, table, request.key);
          // Validate all submitted filters before header or detail BR can write.
          // The actual read still compiles with its live header/Session values.
          compileQuery(
            db,
            document,
            detail.table,
            detailFunction(fn, detail.detail),
            request.query,
          );
          break;
        case 'aggregate':
          aggregateContext(db, fn.id);
          headerReadKeys(fn, table, request.key);
          break;
      }
      return { ...ctx, detail };
    },
    (db, rules, ending, { document, fn, table, detail }) => {
      const readHeader = (key: RecordValues) => {
        const item = runRuleSteps(
          rules,
          loadHeaderSteps(
            db,
            rules,
            document,
            table,
            fn,
            key,
            'AR',
            {},
            {
              ...ending,
              onFetchedFault: fn.type === 'XF300' ? ending.onFault : undefined,
            },
          ),
        );
        if (item === NO_HEADER_ROW) ending.missing('見出しレコードが見つかりません。');
        else if (!ending.isClosing()) return item;
      };
      switch (request.kind) {
        case 'picker':
          return runRuleSteps(
            rules,
            applicationListSteps(db, fn.id, request.query, rules, false, true),
          );
        case 'record':
          if (fn.type === 'XF300' || fn.type === 'XF310') return readHeader(request.key);
          return readApplicationRecord(db, rules, document, table, fn, request.key, ending);
        case 'detail': {
          const header = readHeader(request.key);
          if (header) return readApplicationDetailPage(db, rules, detail!, header, request.query);
          return;
        }
        case 'aggregate': {
          const result = runRuleSteps(
            rules,
            loadAggregateSteps(db, rules, fn.id, request.key, undefined, undefined, ending),
          );
          if (result === NO_HEADER_ROW) {
            ending.missing('見出しレコードが見つかりません。');
            return;
          }
          return result;
        }
        case 'batch':
          return runRuleSteps(rules, batchReadSteps(db, fn.id, request.offers, rules, [], ending));
      }
    },
  );
}

type SyncAggregateValue =
  | OwnedAggregateApproval
  | { kind: 'removal-reviewed'; input: AggregateWrite; message: string }
  | { kind: 'checked' }
  | { kind: 'updated'; key: RecordValues }
  | { kind: 'invalid'; message: string; field?: string };
export type SyncAggregateOutcome = SyncOwnedActionResult<SyncAggregateValue>;

export type WorkspaceAdditionChild = (
  owner: TransactionOwner,
  call: { functionId: string; parameters: ScriptParameters; action: string },
  attach: (child: import('./application-workspace-execution').WorkspaceExecution) => void,
  deliver: () => AggregateAdditionState,
) => Promise<void>;

export type WorkspaceAggregateRowInput = {
  key: RecordValues;
  revision: string;
  rowId: string;
  version: number;
  values: RecordValues;
  header?: RecordValues;
  offerRevision?: string;
  rows?: AggregateWrite['rows'];
};

/** Independently registered direct XF310, without a ScriptExecution root or
 * retained /reply adapter. GET/restore uses the same already-loaded cells. */
export function openSyncAggregateOwner(
  ownership: SyncReadOwner,
  functionId: string,
  key: RecordValues,
  claimAttempt?: (attemptId: string) => void,
) {
  const enteredKey = structuredClone(key);
  return withOwnedReadRules(
    ownership,
    functionId,
    false,
    () => enteredKey,
    (db) => {
      const ctx = aggregateContext(db, functionId);
      const fields = headerReadKeys(ctx.fn, ctx.headerTable, enteredKey);
      const normalize = (input: RecordValues) =>
        Object.fromEntries(
          fields.map((id) => {
            const value = input[id] ?? null;
            const type = ctx.headerTable.fields.find((field) => field.id === id)?.type;
            return [
              id,
              value !== null &&
              /^(SMALLINT|INTEGER|BIGINT)$/.test(type ?? '') &&
              /^[+-]?\d+$/.test(value)
                ? value.replace(/^\+/, '').replace(/^(-?)0+(?=\d)/, '$1')
                : value,
            ];
          }),
        );
      return { ...ctx, fields, normalize, launchKey: normalize(enteredKey) };
    },
    (db, rules, ending, { fn, headerTable, fields, normalize, launchKey }) => {
      const snapshot = runRuleSteps(
        rules,
        loadAggregateSteps(db, rules, fn.id, launchKey, undefined, undefined, ending),
      );
      if (snapshot === NO_HEADER_ROW) {
        ending.missing('見出しレコードが見つかりません。');
        return;
      }
      if (!snapshot || ending.isClosed()) return;
      const frame = new AggregateFrame(db, functionId, launchKey, { rules, snapshot });
      const launchIdentity = (input: RecordValues) => {
        const normalized = normalize(input);
        return fields.map((field) =>
          comparableSqlValue(boundValue(headerTable, field, normalized[field] ?? null)),
        );
      };
      const expectedLaunch = launchIdentity(launchKey);
      const lease = ending.hold();
      let addition: AggregateRowAddition | undefined;
      let additionWork: Promise<unknown> | undefined;
      const additions = new Map<
        string,
        { input: AggregateAdditionInput; result: Promise<AggregateAdditionState> }
      >();
      const operations = aggregateOperations(runtimeApplication(db).document, fn, key);
      // Cache immutable request identity and the actual settlement result, not
      // a callback which would rerun CHECK/SAVE against the same old input.
      const turns = new Map<
        string,
        {
          action: 'check' | 'save' | 'delete';
          input: AggregateWrite;
          result: SyncAggregateOutcome;
          original?: SyncAggregateOutcome;
        }
      >();
      const retries = new Map<
        string,
        { attempt: string; checkpointId: string; result: SyncAggregateOutcome }
      >();
      const approvals = new Map<
        string,
        { reply: OwnedAggregateApprovalReply; result: SyncAggregateOutcome }
      >();
      let blocked: string | undefined;
      let removal: ReturnType<typeof directRemovalContinuation> | undefined;
      let removalAttempt: string | undefined;
      let ended = false;
      let vetoed = false;
      let offer: AppAggregate = frame.restore();
      let staged: AppAggregate | undefined;
      const previews = new Map<
        string,
        {
          input: WorkspaceAggregateRowInput;
          revision: string;
          value: AppRecord & { headerOffer: AppRecord };
        }
      >();
      const publish = (result: SyncAggregateOutcome) => {
        if (result.kind === 'checkpoint-conflict') return;
        ended = result.kind === 'closed' || result.value.kind === 'updated';
        if (staged) offer = staged;
        staged = undefined;
      };
      const readOffer = (entered?: RecordValues) => {
        lease.authorize();
        if (
          entered &&
          (Object.keys(entered).length !== fields.length ||
            !isDeepStrictEqual(launchIdentity(entered), expectedLaunch))
        )
          throw new StorageError('表示された一括編集画面を読み直してください。', 409);
        if (ended || vetoed)
          throw new StorageError('表示された一括編集画面は終了しています。', 409);
        const rowAddition = addition?.state();
        return {
          ...structuredClone(offer),
          directWrite: true as const,
          ...(rowAddition && { rowAddition }),
        };
      };
      const saveOutcome = (attempt: string, result: SyncAggregateOutcome) => {
        turns.get(attempt)!.result = result;
        blocked = result.kind === 'checkpoint-conflict' ? attempt : undefined;
        if (
          result.kind !== 'checkpoint-conflict' &&
          !(result.kind === 'action' && result.value.kind === 'removal-approval')
        ) {
          removal = undefined;
          removalAttempt = undefined;
          // The reviewed offer was staged before handing back the SQL view.
        }
        publish(result);
        return result;
      };
      return Object.freeze({
        projectId: ownership.coordinator.session.projectId,
        functionId,
        offer: readOffer,
        get ended() {
          return ended || lease.ended();
        },
        ownsAddition(child: import('./application-workspace-execution').WorkspaceExecution) {
          return addition?.ownsExecution(child) === true;
        },
        terminalAddition() {
          return addition?.terminalExecution();
        },
        additionActive() {
          return !!additionWork;
        },
        additionPending() {
          return !lease.ended() && addition?.pendingReply() === true;
        },
        async drainAddition() {
          await additionWork?.catch(() => {});
        },
        add(input: AggregateAdditionInput, attempt: string, start: WorkspaceAdditionChild) {
          lease.authorize();
          const prior = additions.get(attempt);
          if (prior) {
            if (!isDeepStrictEqual(prior.input, input))
              throw new StorageError('同じ操作IDに異なる入力は指定できません。', 409);
            return prior.result;
          }
          if (
            !ownership.workspace ||
            ended ||
            vetoed ||
            blocked ||
            removal ||
            additionWork ||
            additions.size >= 128 ||
            input.revision !== offer.revision
          )
            throw new StorageError('行追加を続行できません。', 409);
          readOffer(input.key);
          const request = structuredClone(input);
          const delivery = recordDelivery<AggregateAdditionState>();
          const work = lease.addition(
            () => {
              const { table } = aggregateContext(db, fn.id);
              ownership.workspace!.assertOffer([
                { table: headerTable.id, key: request.key },
                ...offer.rows.map(({ key }) => ({ table: table.id, key })),
                ...(request.action === 'select' && fn.addRowList
                  ? request.selections.map(({ key }) => ({ table: fn.addRowList!.table, key }))
                  : []),
              ]);
              claimAttempt?.(attempt);
            },
            async (owner) => {
              lease.authorize();
              const rows = (addition ??= aggregateRowAddition(frame));
              let result;
              switch (request.action) {
                case 'list':
                  result = await rows.list(request);
                  break;
                case 'select':
                  result = await rows.select(request);
                  break;
                case 'cancel':
                  result = rows.cancel(request.offerId);
                  break;
                case 'finish':
                  result = await rows.finish(request.executionId, true);
                  break;
                case 'call':
                case 'prompt': {
                  const call =
                    request.action === 'prompt'
                      ? await rows.preparePrompt(request)
                      : rows.prepareCall(request.button, request.draft);
                  await start(
                    owner,
                    call,
                    (child) => rows.attach(call.action, child),
                    () => {
                      const state = rows.state();
                      if (state.child && ['waiting', 'running'].includes(state.child.status))
                        delivery.resolve(
                          state.child.checkpointConflict ? { child: state.child } : state,
                        );
                      return state;
                    },
                  );
                  return rows.state();
                }
              }
              if (!result.returnTo) offer = frame.restore();
              return result;
            },
            (result) => !!result.returnTo,
          );
          additionWork = work;
          additions.set(attempt, { input: request, result: delivery.promise });
          void work.then(
            (value) => {
              additionWork = undefined;
              delivery.resolve(value);
            },
            (error: unknown) => {
              additionWork = undefined;
              delivery.reject(error);
            },
          );
          return delivery.promise;
        },
        preview(request: WorkspaceAggregateRowInput) {
          lease.authorize();
          if (
            !ownership.workspace ||
            ended ||
            vetoed ||
            blocked ||
            removal ||
            additionWork ||
            addition?.pendingReply() ||
            request.revision !== offer.revision
          )
            throw new StorageError('表示された一括編集画面を読み直してください。', 409);
          readOffer(request.key);
          const previous = previews.get(request.rowId);
          if (previous && request.version <= previous.input.version) {
            if (
              previous.revision === frame.offerRevision &&
              isDeepStrictEqual(previous.input, request)
            )
              return structuredClone(previous.value);
            throw new StorageError('明細の版が変更されています。', 409);
          }
          if (request.offerRevision !== frame.offerRevision || (!previous && previews.size >= 1000))
            throw new StorageError('明細の版が変更されています。', 409);
          const input = structuredClone(request);
          const result = lease.act(
            () => {
              const { headerTable, table } = aggregateContext(db, fn.id);
              ownership.workspace!.assertOffer([
                { table: headerTable.id, key: input.key },
                ...offer.rows.map(({ key }) => ({ table: table.id, key })),
              ]);
              return input;
            },
            ({ rowId, version, values, header, offerRevision, rows }) => {
              const row = frame.previewRow(rowId, version, values, header, offerRevision, rows);
              const next = frame.restore();
              if (!ending.isClosed()) offer = next;
              return { value: { ...row, headerOffer: next.header } };
            },
            undefined,
            'preview',
          );
          if (result.kind !== 'action') throw new StorageError('明細の読取を終了しました。', 409);
          previews.set(input.rowId, {
            input,
            revision: frame.offerRevision,
            value: structuredClone(result.value),
          });
          return result.value;
        },
        resume(reply: OwnedAggregateApprovalReply): SyncAggregateOutcome {
          lease.authorize();
          const replay = approvals.get(reply.approvalId);
          if (replay) {
            ownership.authorizeApproval?.(functionId);
            if (!isDeepStrictEqual(replay.reply, reply))
              throw new StorageError('明細削除の確認が一致しません。', 409);
            return replay.result;
          }
          if (!ownership.authorizeApproval || !removal || !removalAttempt || blocked || ended)
            throw new StorageError('明細削除の確認は終了しています。', 409);
          const authorize = () => ownership.authorizeApproval!(functionId);
          authorize();
          const result = saveOutcome(removalAttempt, removal.resume(reply, authorize));
          if (ownership.workspace)
            approvals.set(reply.approvalId, { reply: structuredClone(reply), result });
          return result;
        },
        run(
          action: 'check' | 'save' | 'delete',
          requestId: string,
          input: AggregateWrite,
          recoverOnly = false,
        ): SyncAggregateOutcome {
          lease.authorize();
          const prior = turns.get(requestId);
          if (prior) {
            if (prior.action !== action || !isDeepStrictEqual(prior.input, input))
              throw new StorageError('同じ操作IDに異なる入力は指定できません。', 409);
            return prior.original ?? prior.result;
          }
          if (
            recoverOnly ||
            vetoed ||
            blocked ||
            removal ||
            ended ||
            additionWork ||
            addition?.pendingReply() ||
            turns.size >= 128
          )
            throw new StorageError('一括編集の操作を続行できません。', 409);
          const request = structuredClone(input);
          claimAttempt?.(requestId);
          if (action === 'check' && request.rows.some((row) => row.operation === 'delete')) {
            if (
              !operations.check ||
              !operations.remove ||
              !ownership.authorizeApproval ||
              request.rows.some((row) => row.operation === 'create')
            )
              throw new StorageError('この同期編集では明細削除を確認できません。', 422);
            const next = directRemovalContinuation(
              frame,
              lease,
              ending,
              () => {
                staged = frame.restore();
              },
              ownership.workspace?.assertOffer,
            );
            const result = next.start(request);
            removal = next;
            removalAttempt = requestId;
            turns.set(requestId, {
              action,
              input: request,
              result,
              ...(ownership.workspace && { original: result }),
            });
            return saveOutcome(requestId, result);
          }
          const result = lease.act(
            () => {
              if (!operations[action] || (action === 'delete' && !ownership.workspace))
                throw new StorageError('この一括編集では実行できない操作です。', 422);
              if (
                request.rows.some(
                  (row) =>
                    row.operation === 'create' &&
                    (!ownership.workspace || !row.rowId || !frame.rowPreviews.has(row.rowId)),
                )
              )
                throw new StorageError('作成する明細行を確認してください。', 422);
              return admitRetainedRemovalDraft(frame, request, frame.accepted);
            },
            (image) => {
              const before =
                ownership.workspace && action === 'check' ? aggregateSqlChanges(db) : undefined;
              const result =
                action === 'delete'
                  ? frame.runDirectDelete(request, ending, () => {
                      vetoed = ending.holdAfterDeleteVeto();
                    })
                  : frame.runDirectWrite(action, request, ending, image);
              if (before !== undefined && aggregateSqlChanges(db) === before)
                result.checkpoint = false;
              if (!ending.isClosed() && !result.retire) staged = frame.restore();
              return result;
            },
          );
          turns.set(requestId, {
            action,
            input: request,
            result,
            ...(ownership.workspace && { original: result }),
          });
          if (result.kind === 'checkpoint-conflict') blocked = requestId;
          publish(result);
          return result;
        },
        retry(
          requestId: string,
          attempt?: {
            checkpointId: string;
            retryId: string;
            authorize: (conflict: WorkspaceMergeConflict) => void;
          },
          expected?: { action: 'check' | 'save' | 'delete'; input: AggregateWrite },
        ): SyncAggregateOutcome {
          lease.authorize();
          const prior = turns.get(requestId);
          if (
            expected &&
            (!prior ||
              prior.action !== expected.action ||
              !isDeepStrictEqual(prior.input, expected.input))
          )
            throw new StorageError('同じ操作IDに異なる入力は指定できません。', 409);
          const replay = attempt && retries.get(attempt.retryId);
          if (
            replay &&
            replay.attempt === requestId &&
            replay.checkpointId === attempt.checkpointId
          )
            return replay.result;
          if (
            !prior ||
            blocked !== requestId ||
            prior.result.kind !== 'checkpoint-conflict' ||
            (ownership.workspace &&
              (!attempt ||
                replay ||
                retries.size >= 128 ||
                attempt.checkpointId !== prior.result.conflict.checkpoint.checkpointId))
          )
            throw new StorageError('一括編集の確定を再開できません。', 409);
          attempt?.authorize(prior.result.conflict);
          const result = saveOutcome(requestId, prior.result.retry());
          if (attempt)
            retries.set(attempt.retryId, {
              attempt: requestId,
              checkpointId: attempt.checkpointId,
              result,
            });
          return result;
        },
        dispose: () => {
          ended = true;
          lease.dispose();
        },
      });
    },
    true,
  );
}

type DirectRemovalAdvance = { kind: 'next' };

/** The 11b row processor is shared, but the sync owner parks at explicit
 * host boundaries. No retained reply handler or suspended guest stack. */
function directRemovalContinuation(
  frame: AggregateFrame,
  lease: SyncOwnedLease,
  ending: Parameters<AggregateFrame['runDirectWrite']>[2],
  stageOffer: () => void,
  assertOffer?: (rows: readonly { table: string; key: RecordValues }[]) => void,
) {
  let rowNumbers: number[];
  let batch: ReturnType<AggregateFrame['prepareRetainedRemovalBatch']>;
  let input: AggregateWrite;
  let cursor = 0;
  let message = '';
  let pending:
    | { offer: OwnedAggregateApproval; row: ReturnType<typeof batch.prepareSync> }
    | undefined;
  const edit = (): SyncAggregateValue => {
    if (!ending.isClosed()) stageOffer();
    return { kind: 'removal-reviewed', input, message };
  };
  const finishRow = () => {
    cursor++;
    return cursor < batch.indices.length ? { kind: 'next' as const } : edit();
  };
  const fault: RetainedRemovalFault = (phase, error) => {
    if (phase === 'reference') ending.onFault(error);
    else {
      ending.log(error.message);
      frame.rules.mergeReturnMap({ RETURN_CODE: '99' });
      ending.close();
    }
  };
  const prepareRow = () => {
    const index = batch.indices[cursor]!;
    let row: ReturnType<typeof batch.prepareSync>;
    try {
      row = batch.prepareSync(input, index, fault);
    } catch (error) {
      if (
        cursor &&
        !ending.isClosed() &&
        !isTerminalHostError(error) &&
        error instanceof StorageError &&
        error.status === 422
      ) {
        message = error.message;
        return { value: edit() };
      }
      throw error;
    }
    if (row.diagnostic) {
      if (!ending.isClosed()) input = row.reconcile().input;
      message = row.diagnostic.message;
      return { value: edit() };
    }
    const step = { stepId: randomUUID(), approvalId: randomUUID(), revision: row.revision };
    const offer: OwnedAggregateApproval = {
      ...step,
      kind: 'removal-approval',
      // The editor still displays the submitted grid during all approvals.
      // Previously approved rows were already hidden when this CHECK began.
      rowNumber: rowNumbers[index]!,
    };
    pending = { row, offer };
    return { step, value: offer };
  };
  const advance = (
    initial: SyncOwnedActionResult<SyncAggregateValue | DirectRemovalAdvance>,
  ): SyncAggregateOutcome => {
    let result = initial;
    while (result.kind === 'action' && result.value.kind === 'next')
      result = lease.act(() => undefined, prepareRow);
    if (result.kind === 'checkpoint-conflict') {
      const retry = result.retry;
      return { ...result, retry: () => advance(retry()) };
    }
    if (result.kind === 'action' && result.value.kind !== 'next')
      return { ...result, value: result.value };
    if (result.kind === 'closed') return result;
    throw terminalHostError(new Error('Unsettled direct removal.'));
  };
  return {
    start(draft: AggregateWrite) {
      return advance(
        lease.act(
          () => frame.prepareRetainedRemovalBatch(draft, []),
          (admitted) => {
            batch = admitted;
            input = batch.input;
            if (!batch.indices.length) {
              const result = frame.runDirectWrite('check', input, ending, batch.check);
              if (!ending.isClosed()) stageOffer();
              return result;
            }
            let visible = 0;
            rowNumbers = input.rows.map(({ operation }) =>
              operation === 'delete' ? 0 : ++visible,
            );
            return prepareRow();
          },
        ),
      );
    },
    resume(reply: OwnedAggregateApprovalReply, authorize: () => void) {
      const current = pending;
      if (
        !current ||
        reply.stepId !== current.offer.stepId ||
        reply.approvalId !== current.offer.approvalId ||
        reply.revision !== current.offer.revision
      )
        throw new StorageError('明細削除の確認は終了したか、版が変更されています。', 409);
      return advance(
        lease.act<boolean, SyncAggregateValue | DirectRemovalAdvance>(
          () => {
            authorize();
            frame.assertDefinition();
            batch.check.assertSameWriter();
            const detail = input.rows[batch.indices[cursor]!]!.key;
            if (assertOffer && detail) {
              const { table, headerTable } = aggregateContext(frame.db, frame.functionId);
              assertOffer([
                { table: headerTable.id, key: input.key },
                { table: table.id, key: detail },
              ]);
            }
            const choice = Object.getOwnPropertyDescriptor(reply, 'approve')?.value;
            if (typeof choice !== 'boolean')
              throw new StorageError('明細削除の確認を選択してください。', 422);
            return choice;
          },
          (approve) => {
            pending = undefined;
            if (!approve) {
              if (!ending.isClosed()) input = current.row.reconcile().input;
              message = '明細行の削除を取り消しました。';
              return { value: ending.isClosed() ? edit() : finishRow() };
            }
            const next = current.row.approve(ending.isClosed());
            const result = frame.runDirectWrite(
              'check',
              next.input,
              ending,
              batch.check,
              next.check,
            );
            if (ending.isClosed()) return result;
            input = frame.restoreDraft(next.input);
            if (result.value?.kind === 'invalid') {
              message = result.value.message;
              if (!result.checkpoint) return { value: edit() };
            } else message = '明細行を保存前の明細から削除しました。';
            return { ...result, value: finishRow() };
          },
          current.offer,
        ),
      );
    },
  };
}

type RemovalTurn = {
  checkpointChanges?: () => number | undefined;
  onWrite?: (invalidate: () => void) => void;
  beforeRow?: () => void;
  beforeAutomaticCheck?: () => void;
  afterRow?: (admitted: boolean) => void;
};

export function aggregateSqlChanges(db: DatabaseSync) {
  return Number(db.prepare('SELECT total_changes() AS n').get()!.n) - numberingChanges(db);
}

export class AggregateFrame {
  readonly removedRows = new Map<string, { signature: string; entry: PreparedWrite }>();
  rememberRemoval(
    key: string,
    signature: string,
    entry: PreparedWrite,
    before: number,
    turn?: RemovalTurn,
    ruleBodiesWrote?: boolean,
  ) {
    const queued = { signature, entry };
    this.removedRows.set(key, queued);
    // A removal admission owns only SQL issued by its BD rule bodies: field
    // serialization during validation and the automatic CHECK summary must not
    // publish, commit or invalidate through the removal gesture (RV-12).
    // Earlier explicit commits are not undone by a later attempt rollback.
    if (ruleBodiesWrote === false) return;
    if (aggregateSqlChanges(this.db) <= Math.max(before, turn?.checkpointChanges?.() ?? before))
      return;
    // Only invalidate the admission belonging to the SQL that was rolled back.
    const invalidate = () => {
      if (this.removedRows.get(key) === queued) this.removedRows.delete(key);
    };
    onTransactionRollback(this.db, invalidate);
    turn?.onWrite?.(invalidate);
  }
  private rulesClosed = false;
  readonly rules: RuleExecution;
  readonly snapshot: AppAggregate;
  /** Immutable DB snapshot, trusted user input and current guest values are separate. */
  readonly offer: AppAggregate;
  readonly accepted: AppAggregate;
  membership: string | undefined;
  private retainedCheckDetailKeysBefore?: RecordValues[];
  private retainedCheckSelectionBefore?: string[];
  private pendingRowPreview?: {
    row: NonNullable<ExecutionReply['row']>;
    initial: boolean;
    currentOffer: boolean;
    stagedRevision: string;
  };
  readonly rowPreviews = new Map<
    string,
    {
      scope: RecordValues;
      offer: AppRecord;
      accepted: AppRecord;
      version: number;
      initialized?: boolean;
    }
  >();
  constructor(
    readonly db: DatabaseSync,
    readonly functionId: string,
    key: RecordValues,
    retained?: {
      rules: RuleExecution;
      snapshot: AppAggregate;
      openPreviewScope?: () => (discard: boolean) => void;
    },
  ) {
    this.#openPreviewScope = retained?.openPreviewScope;
    const { document, fn } = aggregateContext(db, functionId);
    this.rules = retained?.rules ?? new RuleExecution(db, document, fn.id);
    const session = runtimeSession(db);
    const checkpoint = structuredClone(session);
    try {
      this.snapshot =
        retained?.snapshot ?? transaction(db, () => loadAggregate(db, this.rules, functionId, key));
      this.offer = structuredClone(this.snapshot);
      this.accepted = structuredClone(this.snapshot);
      // Do not turn a suppressed native read back into a failure by replaying
      // it for Web-only optimistic membership bookkeeping. This offer can close
      // normally but cannot authorize a write without a fresh complete read.
      if (!incompleteAggregateReads.has(this.snapshot))
        this.membership = aggregateMembership(db, functionId, this.snapshot.header.values);
    } catch (error) {
      restoreRuntimeSession(session, checkpoint);
      if (!retained) this.close();
      throw error;
    }
  }
  /** Prepare a static identity, without evaluating user code. Globals, closures,
   * lexical bindings and opaque guest state cannot be selectively rolled back. */
  private stageRowPreview(rowId: string, version: number, values: RecordValues) {
    this.assertDefinition();
    const initial = !this.rowPreviews.has(rowId);
    if (initial) {
      // A cancelled intent keeps the authorized, correctable row identity.
      // No user rules/script SQL run here; no calculated constraints become accepted.
      const { document, table, headerTable, detail } = aggregateContext(this.db, this.functionId);
      if (this.rowPreviews.size >= 1000) fail('新しい明細は1000行までです。');
      const links = Object.fromEntries(
        detailKeyMapping(headerTable, table, detail).map((pair) => [
          pair.detail,
          this.snapshot.header.values[headerTable.id + '.' + pair.header] ?? null,
        ]),
      );
      assertNewRowInput(table, detail.columns, values, links);
      const input = { ...values, ...links };
      const scope = {
        ...nonlocalValues(document, table, this.offer.header.values),
        ...Object.fromEntries(
          table.fields.map((field) => [table.id + '.' + field.id, input[field.id] ?? null]),
        ),
      };
      for (const reference of table.references) {
        for (const field of referenceScopeFields(this.db, document, table, reference))
          scope[(reference.alias || reference.target) + '.' + field.id] ??= null;
      }
      // Do not even enter the guest VM here: script-defined getters/prototypes
      // and overwritten globals could run during binding or state serialization.
      const offer: AppRecord = { key: {}, revision: '', values: { ...scope } };
      const accepted = {
        ...offer,
        values: {
          ...this.offer.header.values,
          ...Object.fromEntries(table.fields.map((field) => [table.id + '.' + field.id, null])),
        },
      };
      stageAcceptedInput(table, accepted, input);
      this.rowPreviews.set(rowId, { scope, offer, accepted, version: version - 1 });
    }
    return initial;
  }
  /** Initialize only inside an acknowledged row/CHECK/save turn, never intent
   * preparation. Retain the same scope identity and new-row old-value sentinels. */
  initializeRowPreview(rowId: string, scope?: RecordValues) {
    const preview = this.rowPreviews.get(rowId);
    if (!preview || preview.initialized) return;
    preview.initialized = true;
    const { table } = aggregateContext(this.db, this.functionId);
    const current = scope ?? preview.scope;
    this.rules.initialize(table, localValues(table, current), current);
    this.rules.initializeOldForCreate(current, table);
  }
  prepareRowPreview(row: NonNullable<ExecutionReply['row']>) {
    this.finishRowPreview();
    const currentOffer = row.offerRevision === this.offerRevision;
    const initial = this.stageRowPreview(row.rowId, row.version, row.values);
    this.pendingRowPreview = {
      row: structuredClone(row),
      initial,
      currentOffer,
      stagedRevision: this.offerRevision,
    };
  }
  /** This is an acknowledged execution turn, not a discardable script transaction.
   * The common client holds edits through this turn, as native synchronous BC does. */
  acceptRowPreview(row: NonNullable<ExecutionReply['row']>) {
    let currentOffer = row.offerRevision === this.offerRevision;
    if (this.pendingRowPreview) {
      const pending = this.pendingRowPreview;
      if (!isDeepStrictEqual(pending.row, row))
        throw new StorageError('実行する行の確認が最新の準備と一致しません。', 409);
      currentOffer = pending.currentOffer && pending.stagedRevision === this.offerRevision;
      this.pendingRowPreview = undefined;
    } else this.stageRowPreview(row.rowId, row.version, row.values);
    // Static staging adds a row to the offer hash but does not revoke input
    // authorized against the unchanged header/constraints immediately before it.
    return currentOffer ? this.offerRevision : row.offerRevision;
  }
  get rowPreviewIntent() {
    const row = this.pendingRowPreview?.row;
    return row ? { rowId: row.rowId, version: row.version } : undefined;
  }
  finishRowPreview() {
    this.pendingRowPreview = undefined;
  }
  discardRowPreview(rowId: string, version: number) {
    const pending = this.pendingRowPreview;
    if (!pending || pending.row.rowId !== rowId || pending.row.version !== version)
      throw new StorageError('破棄する行の確認が最新の応答と一致しません。', 409);
    // No user code has run: every script-owned state (including inaccessible
    // closure/lexical state) is still coherent with the unchanged calculations.
    if (pending.initial) this.rowPreviews.get(rowId)!.version = version;
    this.pendingRowPreview = undefined;
  }
  rebaseCheckOwnerState() {
    if (
      this.membership === undefined ||
      this.retainedCheckDetailKeysBefore === undefined ||
      this.retainedCheckSelectionBefore === undefined
    )
      return false;
    const { document, fn, table, headerTable, detail } = aggregateContext(this.db, this.functionId);
    let currentHeader: AppRecord;
    try {
      currentHeader = record(
        this.db,
        document,
        headerTable,
        rawRecord(this.db, document, headerTable, this.snapshot.header.key, fn),
      );
    } catch (error) {
      if (error instanceof StorageError && error.status === 404) {
        return false;
      }
      throw error;
    }
    const headerValues = { ...this.snapshot.header.values };
    for (const field of runtimeTableFields(this.db, document, headerTable))
      headerValues[headerTable.id + '.' + field.id] = currentHeader.values[field.id] ?? null;
    const currentRows = aggregateDetailRecords(this.db, this.functionId, headerValues);
    const identity = (key: RecordValues) =>
      JSON.stringify(
        primaryKey(table).map((id) => comparableSqlValue(boundValue(table, id, key[id] ?? null))),
      );
    const currentByKey = new Map(currentRows.map((row) => [identity(row.key), row]));
    const previousKeys = this.retainedCheckDetailKeysBefore.map(identity);
    const snapshotKeys = this.snapshot.rows.map((row) => identity(row.key));
    if (
      currentByKey.size !== previousKeys.length ||
      previousKeys.some((key) => !currentByKey.has(key)) ||
      snapshotKeys.some((key) => !currentByKey.has(key))
    )
      return false;
    const currentSelection = aggregateSelectedDetailKeys(
      this.db,
      this.functionId,
      currentRows,
      headerValues,
    );
    if (
      currentSelection === undefined ||
      JSON.stringify(currentSelection) !== JSON.stringify(this.retainedCheckSelectionBefore)
    )
      return false;
    const headerRevision = currentHeader.revision;
    const rowRevisions = this.snapshot.rows.map(
      (row) => currentByKey.get(identity(row.key))!.revision,
    );
    const revision = createHash('sha256')
      .update(
        JSON.stringify([
          this.snapshot.definitionRevision,
          fn.id,
          detail.id,
          headerRevision,
          this.snapshot.rows.map((row, index) => [row.key, rowRevisions[index]]),
        ]),
      )
      .digest('hex');
    for (const aggregate of [this.snapshot, this.offer, this.accepted]) {
      aggregate.header.revision = headerRevision;
      for (let index = 0; index < rowRevisions.length; index++)
        aggregate.rows[index]!.revision = rowRevisions[index]!;
      aggregate.revision = revision;
    }
    this.membership = aggregateMembership(this.db, this.functionId, headerValues);
    return true;
  }
  captureRetainedCheckDetailKeys() {
    const rows = aggregateDetailRecords(this.db, this.functionId, this.snapshot.header.values);
    this.retainedCheckDetailKeysBefore = rows.map((row) => row.key);
    this.retainedCheckSelectionBefore = aggregateSelectedDetailKeys(
      this.db,
      this.functionId,
      rows,
      this.snapshot.header.values,
    );
  }
  refreshOffer() {
    this.rules.projectOffer(() => this.refreshProjectedFields());
  }
  private refreshProjectedFields() {
    const { document, table, headerTable } = aggregateContext(this.db, this.functionId);
    const refresh = (
      target: ModelTable,
      offer: AppRecord,
      accepted: AppRecord,
      scope: RecordValues,
    ) => {
      const cells = this.rules.states(scope, true);
      offer.fieldStates = offeredStates(this.rules, scope);
      for (const source of Object.keys(offer.values)) {
        const cell = cells[source.replace('.', '_')];
        if (!cell) continue;
        const value = cell.value == null ? null : String(cell.value);
        const resolved = sourceField(document, target, source);
        try {
          if (resolved && !resolved.field.virtual)
            normalizeFieldValue(resolved.field, value, false);
          offer.values[source] = value;
        } catch (error) {
          if (!(error instanceof StorageError)) throw error;
          // Invalid user text is not trusted. Invalid *rule calculations* must remain current,
          // however: replacing them would reload a valid value while retaining the one-time variant.
          offer.values[source] = cell.ruleAssigned ? value : (accepted.values[source] ?? null);
        }
      }
    };
    refresh(headerTable, this.offer.header, this.accepted.header, this.snapshot.header.values);
    for (let index = 0; index < this.offer.rows.length; index++)
      refresh(
        table,
        this.offer.rows[index]!,
        this.accepted.rows[index]!,
        this.snapshot.rows[index]!.values,
      );
    for (const preview of this.rowPreviews.values())
      if (preview.initialized) refresh(table, preview.offer, preview.accepted, preview.scope);
  }
  private retainAccepted(accepted: AppAggregate) {
    this.accepted.header.values = accepted.header.values;
    for (let index = 0; index < this.accepted.rows.length; index++)
      this.accepted.rows[index]!.values = accepted.rows[index]!.values;
    this.refreshOffer();
  }
  assertDefinition() {
    const active = this.db
      .prepare('SELECT active, document FROM xtea_application WHERE id = 1')
      .get();
    if (
      Number(active?.active) !== this.snapshot.definitionRevision ||
      active?.document !== runtimeApplication(this.db).document.id
    )
      throw new StorageError('実行中の定義が変更されています。最新の画面を開いてください。', 409);
  }
  get offerRevision() {
    return createHash('sha256')
      .update(
        JSON.stringify([this.offer, [...this.rowPreviews].map(([id, row]) => [id, row.offer])]),
      )
      .digest('hex');
  }
  restore() {
    this.assertDefinition();
    return structuredClone({
      ...this.offer,
      offerRevision: this.offerRevision,
      ...(this.rowPreviews.size
        ? {
            previews: Object.fromEntries([...this.rowPreviews].map(([id, row]) => [id, row.offer])),
            previewVersions: Object.fromEntries(
              [...this.rowPreviews].map(([id, row]) => [id, row.version]),
            ),
          }
        : {}),
    });
  }
  restoreDraft(input: AggregateWrite): AggregateWrite {
    const { table, headerTable, detail } = aggregateContext(this.db, this.functionId);
    const linked = new Set(detailKeyMapping(headerTable, table, detail).map((pair) => pair.detail));
    const identity = (key?: RecordValues) => {
      if (!key) return undefined;
      try {
        return JSON.stringify(
          primaryKey(table).map((id) => comparableSqlValue(boundValue(table, id, key[id] ?? null))),
        );
      } catch (error) {
        if (error instanceof StorageError) return undefined;
        throw error;
      }
    };
    const existing = (rows: AppRecord[], key?: RecordValues) => {
      const token = identity(key);
      return token === undefined ? undefined : rows.find((row) => identity(row.key) === token);
    };
    const values = (
      target: ModelTable,
      draft: RecordValues,
      offer?: AppRecord,
      accepted?: AppRecord,
      create = false,
    ) => {
      const result = { ...draft };
      if (!offer) return result;
      for (const [id, value] of Object.entries(draft)) {
        const field = target.fields.find((field) => field.id === id && !field.virtual);
        if (!field) continue;
        const source = target.id + '.' + id;
        const state = offer.fieldStates?.[source];
        const readonly =
          state &&
          (!state.enabled ||
            (!state.editable && !(create && primaryKey(target).includes(id) && !linked.has(id))));
        if (value !== accepted?.values[source] && value !== offer.values[source] && !readonly)
          continue;
        try {
          normalizeFieldValue(field, value, false);
          result[id] = offer.values[target.id + '.' + id] ?? null;
        } catch (error) {
          if (!(error instanceof StorageError)) throw error;
          // Keep invalid user text for correction rather than replacing it with the trusted fallback.
        }
      }
      return result;
    };
    return {
      ...input,
      ...(input.offerRevision ? { offerRevision: this.offerRevision } : {}),
      header: values(headerTable, input.header, this.offer.header, this.accepted.header),
      rows: input.rows.map((row) => {
        const offered = row.rowId
          ? this.rowPreviews.get(row.rowId)?.offer
          : existing(this.offer.rows, row.key);
        return {
          ...row,
          ...(row.operation !== 'create' && offered && { revision: offered.revision }),
          values: values(
            table,
            row.values,
            offered,
            row.rowId
              ? this.rowPreviews.get(row.rowId)?.accepted
              : existing(this.accepted.rows, row.key),
            row.operation === 'create',
          ),
        };
      }),
    };
  }
  previewRow(
    rowId: string,
    version: number,
    values: RecordValues,
    header?: RecordValues,
    offerRevision?: string,
    rows?: AggregateWrite['rows'],
  ) {
    return this.preview(() =>
      runRuleSteps(
        this.rules,
        this.previewRowSteps(rowId, version, values, header, offerRevision, rows),
      ),
    );
  }
  async previewRowAsync(
    rowId: string,
    version: number,
    values: RecordValues,
    header?: RecordValues,
    offerRevision?: string,
    rows?: AggregateWrite['rows'],
  ) {
    const admission = this.rules.interactive && !this.rowPreviews.get(rowId)?.initialized;
    return await this.previewAsync(
      () =>
        runRuleStepsAsync(
          this.rules,
          this.previewRowSteps(rowId, version, values, header, offerRevision, rows),
        ),
      admission,
    );
  }
  private *previewRowSteps(
    rowId: string,
    version: number,
    values: RecordValues,
    header?: RecordValues,
    offerRevision?: string,
    rows?: AggregateWrite['rows'],
  ): RuleSteps<AppRecord> {
    this.assertDefinition();
    const { document, fn, table, headerTable, detail } = aggregateContext(this.db, this.functionId);
    if (rows)
      validateAggregateAdditionDraft(this, {
        header: header ?? {},
        rows: rows.filter((row) => row.rowId !== rowId),
      });
    return yield* this.previewRowBody(rowId, version, values, header, offerRevision, rows, {
      document,
      fn,
      table,
      headerTable,
      detail,
    });
  }
  /** SQL/session effects and accepted input are speculative; script execution
   * is acknowledged. Never rewind fields independently of opaque globals,
   * closures, prototypes or lexical state, including rejected candidate groups.
   * Business rows/new-row publication remain atomic; script state stays coherent. */
  preview<T>(operation: () => T): T {
    const session = runtimeSession(this.db);
    const checkpoint = structuredClone(session);
    const header = structuredClone(this.offer.header);
    const accepted = structuredClone(this.accepted);
    const previews = new Map(
      [...this.rowPreviews].map(([id, row]) => [
        id,
        { ...row, accepted: structuredClone(row.accepted) },
      ]),
    );
    const name = 'aggregate_preview_' + randomUUID().replaceAll('-', '');
    const endPreview = beginTransactionPreview(this.db);
    this.db.exec('SAVEPOINT ' + name);
    try {
      return operation();
    } catch (error) {
      this.offer.header = header;
      Object.assign(this.accepted, accepted);
      for (const [id, row] of previews)
        this.rowPreviews.set(id, {
          ...row,
          initialized: this.rowPreviews.get(id)?.initialized || row.initialized,
        });
      throw error;
    } finally {
      try {
        this.refreshOffer();
      } finally {
        try {
          this.db.exec('ROLLBACK TO ' + name + '; RELEASE ' + name);
        } finally {
          // Serialization can invoke guest accessors too. Session attributes,
          // like other script-owned state, survive SQL preview rollback.
          restoreRuntimeSession(session, checkpoint);
          endPreview();
        }
      }
    }
  }
  readonly #openPreviewScope?: () => (discard: boolean) => void;

  async previewAsync<T>(operation: () => Promise<T>, retainSql = false): Promise<T> {
    const session = runtimeSession(this.db);
    const checkpoint = structuredClone(session);
    const header = structuredClone(this.offer.header);
    const accepted = structuredClone(this.accepted);
    const previews = new Map(
      [...this.rowPreviews].map(([id, row]) => [
        id,
        { ...row, accepted: structuredClone(row.accepted) },
      ]),
    );
    const name = 'aggregate_preview_' + randomUUID().replaceAll('-', '');
    const settleScope = this.#openPreviewScope?.();
    const endPreview = beginTransactionPreview(this.db, retainSql ? 'reversible' : 'mirror');
    if (!settleScope) this.db.exec('SAVEPOINT ' + name);
    let completed = false;
    let terminal: Error | undefined;
    const cleanup = () => {
      const keep = retainSql && completed;
      try {
        try {
          // No offer will be returned after a terminal refusal. In particular,
          // a guest getter must not replace the host's failed counter restore.
          if (!completed && !terminal) this.refreshOffer();
        } finally {
          try {
            if (settleScope) settleScope(!keep);
            else this.db.exec((keep ? '' : 'ROLLBACK TO ' + name + '; ') + 'RELEASE ' + name);
          } finally {
            if (!keep) restoreRuntimeSession(session, checkpoint);
            endPreview();
          }
        }
      } catch (error) {
        throw terminal ?? error;
      }
    };
    try {
      const result = await operation();
      this.refreshOffer();
      if (retainSql) endPreview(true);
      completed = true;
      return result;
    } catch (error) {
      if (isTerminalHostError(error)) {
        terminal = error;
        throw error;
      }
      this.offer.header = header;
      Object.assign(this.accepted, accepted);
      // Once guest fields exist, retaining their VM also retains initialization:
      // reloading a static baseline later would erase a consumed calculation.
      for (const [id, row] of previews)
        this.rowPreviews.set(id, {
          ...row,
          initialized: this.rowPreviews.get(id)?.initialized || row.initialized,
        });
      throw error;
    } finally {
      cleanup();
    }
  }
  /** Detail BC shares the parent's field objects, including changed values and constraints. */
  acceptHeader() {
    const states = this.rules.states(this.snapshot.header.values);
    for (const source of Object.keys(this.offer.header.values)) {
      const field = states[source.replace('.', '_')];
      if (field)
        this.offer.header.values[source] = field.value == null ? null : String(field.value);
    }
    this.offer.header.fieldStates = offeredStates(this.rules, this.snapshot.header.values);
    return structuredClone(this.offer.header);
  }
  private *previewRowBody(
    rowId: string,
    version: number,
    values: RecordValues,
    header: RecordValues | undefined,
    offerRevision: string | undefined,
    rows: AggregateWrite['rows'] | undefined,
    {
      document,
      fn,
      table,
      headerTable,
      detail,
    }: Pick<
      ReturnType<typeof aggregateContext>,
      'document' | 'fn' | 'table' | 'headerTable' | 'detail'
    >,
  ): RuleSteps<AppRecord> {
    const links = Object.fromEntries(
      detailKeyMapping(headerTable, table, detail).map((pair) => [
        pair.detail,
        this.snapshot.header.values[headerTable.id + '.' + pair.header] ?? null,
      ]),
    );
    const previous = this.rowPreviews.get(rowId);
    if (previous && version <= previous.version) return structuredClone(previous.offer);
    if (!previous && this.rowPreviews.size >= 1000) fail('新しい明細は1000行までです。');
    const currentOffer = offerRevision === this.offerRevision;
    if (header) {
      const edits = aggregateInputEdits(
        headerTable,
        this.offer.header,
        this.accepted.header,
        header,
        currentOffer,
      );
      assertOfferedFields(headerTable, fn.fields, this.offer.header, edits);
      const mapping = detailKeyMapping(headerTable, table, detail);
      for (const pair of mapping)
        if (
          Object.hasOwn(edits, pair.header) &&
          comparableSqlValue(boundValue(headerTable, pair.header, edits[pair.header] ?? null)) !==
            comparableSqlValue(
              boundValue(
                headerTable,
                pair.header,
                this.snapshot.header.values[headerTable.id + '.' + pair.header] ?? null,
              ),
            )
        )
          fail('明細と対応する見出し項目は一括編集で変更できません。');
      stageAcceptedInput(headerTable, this.accepted.header, edits);
      const headerScope = { ...this.offer.header.values };
      this.rules.transferScope(this.snapshot.header.values, headerScope);
      this.rules.applyInput(
        headerTable,
        { ...localValues(headerTable, headerScope), ...edits },
        headerScope,
      );
      this.refreshOffer();
    }
    const edits = previous
      ? aggregateInputEdits(table, previous.offer, previous.accepted, values, currentOffer)
      : values;

    // Accept only changes permitted by the last server-owned offer for this row.
    assertNewRowInput(
      table,
      detail.columns,
      edits,
      links,
      previous?.offer.fieldStates,
      previous?.offer.values,
    );
    if (previous) stageAcceptedInput(table, previous.accepted, edits);
    const input = {
      ...(previous ? localValues(table, previous.offer.values) : {}),
      ...edits,
      ...links,
    };
    if (!previous?.initialized) {
      const number = this.newRowNumber(rows, rowId);
      Object.assign(input, number);
      if (previous)
        for (const [id, value] of Object.entries(number))
          previous.scope[table.id + '.' + id] = value;
    }
    const scope = previous?.scope ?? {
      ...nonlocalValues(document, table, this.offer.header.values),
      ...Object.fromEntries(
        table.fields.map((field) => [table.id + '.' + field.id, input[field.id] ?? null]),
      ),
    };
    Object.assign(scope, nonlocalValues(document, table, this.offer.header.values));
    if (!previous) {
      const offer: AppRecord = { key: {}, revision: '', values: { ...scope } };
      const accepted = {
        ...offer,
        values: {
          ...this.offer.header.values,
          ...Object.fromEntries(table.fields.map((field) => [table.id + '.' + field.id, null])),
        },
      };
      stageAcceptedInput(table, accepted, input);
      // referenceSteps will initialize this scope before evaluating any rule.
      this.rowPreviews.set(rowId, { scope, offer, accepted, version, initialized: true });
    }
    if (previous) {
      this.initializeRowPreview(rowId, scope);
      const except = this.rules.sharedHeaderSources(scope);
      this.rules.clearErrors(scope, except);
      this.rules.resetEditable(scope, except);
    }
    const result = yield* referenceSteps(
      this.db,
      this.rules,
      document,
      table,
      input,
      detailFunction(fn, detail),
      this.offer.header.values,
      'BC',
      undefined,
      undefined,
      scope,
      undefined,
      !!previous,
      false,
    );
    const offer: AppRecord = {
      key: {},
      revision: '',
      values: { ...result },
      fieldStates: offeredStates(this.rules, result),
    };
    this.acceptHeader();
    this.rowPreviews.set(rowId, {
      scope: result,
      offer,
      accepted: this.rowPreviews.get(rowId)!.accepted,
      version,
      initialized: true,
    });

    return structuredClone(offer);
  }
  /** XF310:1987–2034 scans the active grid, excluding removed rows, before BC.
   * These are draft keys, not durable number reservations. Re-preview keeps the key. */
  newRowNumber(rows?: AggregateWrite['rows'], excludeId?: string): RecordValues {
    const { table } = aggregateContext(this.db, this.functionId);
    const field = recordAutoDetailField(table);
    if (!field) return {};
    const candidates = rows
      ? rows
          .filter((row) => row.operation !== 'delete' && (!excludeId || row.rowId !== excludeId))
          .map((row) => {
            const preview = row.rowId ? this.rowPreviews.get(row.rowId) : undefined;
            return preview
              ? localValues(table, preview.offer.values)
              : { ...row.key, ...row.values };
          })
      : [
          ...this.snapshot.rows.map((row) => row.key),
          ...[...this.rowPreviews]
            .filter(([id]) => id !== excludeId)
            .map(([, row]) => localValues(table, row.offer.values)),
        ];
    let last = 0n;
    for (const row of candidates) {
      const number = row[field];
      if (number != null && /^\d+$/.test(number)) {
        const current = BigInt(number);
        if (current > last) last = current;
      }
    }
    return {
      [field]: normalizeFieldValue(
        table.fields.find((item) => item.id === field)!,
        String(last + 1n),
        true,
      ),
    };
  }
  async deleteAsync(input: AggregateWrite, onHeaderVeto: () => void) {
    if (!this.db.isTransaction) throw new Error('対話一括編集には共有取引が必要です。');
    const accepted = structuredClone(this.accepted);
    let completed = false;
    try {
      await runRuleStepsAsync(this.rules, aggregateDeleteSteps(this.db, input, this, accepted));
      completed = true;
    } catch (error) {
      // The owning transaction must receive the native shared-rollback reason
      // before recovery invokes guest serializers. A recovery exception can
      // replace this veto, but must not erase its data-effect boundary or lose
      // its own recoverable/fatal severity.
      if (error instanceof AggregateDeleteVeto) onHeaderVeto();
      throw error;
    } finally {
      const endRecoveryPreview = !completed ? beginTransactionPreview(this.db) : undefined;
      try {
        this.retainAccepted(accepted);
      } finally {
        endRecoveryPreview?.();
      }
    }
  }
  close() {
    this.finishRowPreview();
    try {
      if (!this.rulesClosed) {
        this.rulesClosed = true;
        this.rules.close();
      }
    } finally {
      closeDatabase(this.db);
    }
  }
  async writeAsync(
    input: AggregateWrite,
    checkOnly = false,
    options?: {
      onBeforeUpdateFault?: (error: unknown) => void;
      onCheckHeaderFault?: (error: unknown, restoreNumbers: () => void) => void;
      rollbackConstraint?: (error: Error) => void;
      hasPendingCallerWrite?: () => boolean;
      removalTurn?: RemovalTurn;
    },
  ) {
    if (!this.db.isTransaction) throw new Error('対話一括編集には共有取引が必要です。');
    const accepted = structuredClone(this.accepted);
    let completed = false;
    let terminal = false;
    try {
      const result = await runRuleStepsAsync(
        this.rules,
        aggregateWriteSteps(
          this.db,
          this.functionId,
          input,
          this,
          accepted,
          checkOnly,
          options?.rollbackConstraint,
          options?.onBeforeUpdateFault,
          options?.onCheckHeaderFault,
          options?.removalTurn,
        ),
      );
      const publishCheck =
        checkOnly && (result.wroteSummary || options?.hasPendingCallerWrite?.() === true);
      completed = true;
      return { ...result, publishCheck };
    } catch (error) {
      terminal = isTerminalHostError(error);
      throw error;
    } finally {
      // A terminal restore refusal wins before any reconciliation getter runs.
      if (!terminal) this.retainWriteOffer(accepted, checkOnly, completed);
    }
  }

  /** Private retained CHECK: hand reconciliation to the owner before any
   * guest getter can run. The borrowed action settles a native body fault first. */
  async validateRetainedCheck(
    input: AggregateWrite,
    deferRecovery: (recover: () => void) => void,
    removal?: RetainedRemovalCheck,
  ) {
    if (!this.db.isTransaction) throw new Error('対話一括編集には共有取引が必要です。');
    if (!removal && input.rows.some((row) => row.operation === 'delete'))
      throw terminalHostError(new Error('Unported retained CHECK removal.'));
    const accepted = removal?.accepted ?? structuredClone(this.accepted);
    const writesBefore = aggregateSqlChanges(this.db);
    deferRecovery(() => this.retainWriteOffer(accepted, true, false));
    try {
      await runRuleStepsAsync(
        this.rules,
        aggregateWriteSteps(
          this.db,
          this.functionId,
          input,
          this,
          accepted,
          true,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          removal,
          true,
        ),
      );
      if (aggregateSqlChanges(this.db) !== writesBefore) this.rebaseCheckOwnerState();
    } finally {
      this.retainedCheckDetailKeysBefore = undefined;
      this.retainedCheckSelectionBefore = undefined;
    }
  }

  /** Admit the whole embedded intent before the first BD or checkpoint.
   * Only this synchronous host turn can create the ordered continuation. */
  prepareRetainedRemovalBatch(draft: AggregateWrite, newRows: readonly number[]) {
    const { table } = aggregateContext(this.db, this.functionId);
    const freshNew = new Set(newRows);
    if (
      freshNew.size !== newRows.length ||
      newRows.some((index) => draft.rows[index]?.operation !== 'create')
    )
      fail('削除する新しい明細行を選び直してください。');
    const indices: number[] = [];
    const input = {
      ...draft,
      rows: draft.rows.map((row, index) => {
        if (freshNew.has(index)) indices.push(index);
        if (
          row.operation !== 'delete' ||
          (row.key && this.removedRows.has(aggregateRowIdentity(table, row.key)))
        )
          return row;
        indices.push(index);
        return { ...row, operation: 'update' as const };
      }),
    };
    const image = admitRetainedRemovalDraft(this, input, this.accepted);
    assertEmbeddedCheckAdmission(this, image);
    return {
      input,
      indices,
      check: { ...image, accepted: structuredClone(this.accepted) },
      prepare: (next: AggregateWrite, index: number, fault: RetainedRemovalFault) =>
        this.#prepareRemoval(next, index, fault, image),
      prepareSync: (next: AggregateWrite, index: number, fault: RetainedRemovalFault) => {
        const accepted = structuredClone(this.accepted);
        const prepared = runRuleSteps(
          this.rules,
          retainedRemovalSteps(this, next, index, accepted, fault, image),
        );
        return this.#removalReconciliation(next, accepted, prepared);
      },
    };
  }

  /** Single selected REMOVE_ROW gesture (11a). */
  async prepareRetainedRemoval(
    draft: AggregateWrite,
    rowIndex: number,
    fault: RetainedRemovalFault,
  ) {
    return this.#prepareRemoval(draft, rowIndex, fault);
  }

  async #prepareRemoval(
    draft: AggregateWrite,
    rowIndex: number,
    fault: RetainedRemovalFault,
    image?: RetainedRemovalImage,
  ) {
    const accepted = structuredClone(this.accepted);
    const prepared = await runRuleStepsAsync(
      this.rules,
      retainedRemovalSteps(this, draft, rowIndex, accepted, fault, image),
    );
    return this.#removalReconciliation(draft, accepted, prepared);
  }

  #removalReconciliation<T>(draft: AggregateWrite, accepted: AppAggregate, prepared: T) {
    const reconcile = () => {
      this.retainWriteOffer(accepted, true, false);
      return { offer: this.restore(), input: this.restoreDraft(draft) };
    };
    return { ...prepared, reconcile };
  }

  /** Private retained write handoff. No implicit recovery or transaction wrapper:
   * the bound owner decides the native tail before any recovery getter runs. */
  async writeRetained(
    action: 'save' | 'delete',
    input: AggregateWrite,
    turn: RetainedAggregateWriteTurn,
    deferRecovery: (recover: () => void) => void,
  ): Promise<'updated' | 'deleted' | 'head-rejected'> {
    if (!this.db.isTransaction)
      throw terminalHostError(new Error('Missing retained write transaction.'));
    if (input.rows.some(({ operation }) => operation === 'delete'))
      assertRetainedTableUpdate(aggregateContext(this.db, this.functionId).table);
    const accepted = structuredClone(this.accepted);
    deferRecovery(() => this.retainWriteOffer(accepted, false, false));
    if (action === 'delete') {
      const deleted = await runRuleStepsAsync(
        this.rules,
        aggregateDeleteSteps(this.db, input, this, accepted, turn),
      );
      return deleted ? 'deleted' : 'head-rejected';
    }
    const result = await runRuleStepsAsync(
      this.rules,
      aggregateWriteSteps(
        this.db,
        this.functionId,
        input,
        this,
        accepted,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        turn,
      ),
    );
    // 1752 follows the header AU even after a caught detail statement rejection.
    return result.rejectionCode === '99' ? 'head-rejected' : 'updated';
  }

  runDirectDelete(
    input: AggregateWrite,
    ending: SyncReadEnding & { rewind: () => void },
    onVeto: () => void,
  ): { value?: SyncAggregateValue; checkpoint?: boolean; retire?: boolean } {
    try {
      const deleted = runRuleSteps(
        this.rules,
        aggregateDeleteSteps(this.db, input, this, structuredClone(this.accepted)),
      );
      if (!deleted && !ending.isClosed())
        throw terminalHostError(new Error('Header DELETE did not finish.'));
      if (ending.isClosed()) {
        ending.rewind();
        return {};
      }
      validateReturnMap(this.rules.snapshotMaps(true).returnMap, this.functionId);
      return { value: { kind: 'updated', key: input.key }, checkpoint: true, retire: true };
    } catch (error) {
      if (error instanceof AggregateDeleteVeto) {
        ending.rewind();
        onVeto();
        return {
          value: {
            kind: 'invalid',
            message: error.message,
            ...(error.field && { field: error.field }),
          },
        };
      }
      if (isOrdinaryScriptFault(error)) {
        ending.onFault(error);
        return {};
      }
      throw error;
    }
  }

  /** Sync CHECK/SAVE uses the 10b rule/DML plan, not the legacy wrapper that
   * commits or rewinds at request exit. The caller settles the native tail. */
  runDirectWrite(
    action: 'check' | 'save',
    input: AggregateWrite,
    ending: SyncReadEnding & {
      rewind: () => void;
      log: (message: string) => void;
      close: (origin?: 'statement-rollback') => void;
    },
    image: RetainedRemovalImage,
    removal?: RetainedRemovalCheck,
  ): { value?: SyncAggregateValue; checkpoint?: boolean; retire?: boolean } {
    const check = action === 'check';
    const accepted = removal?.accepted ?? structuredClone(this.accepted);
    const onReferenceFault = (error: unknown) => {
      if (!isOrdinaryScriptFault(error)) throw error;
      ending.onFault(error);
    };
    let persisting = false;
    const rejectWrite = (error: Error) => {
      ending.rewind();
      ending.log(error.message);
      this.rules.mergeReturnMap({ RETURN_CODE: '99' });
      ending.close('statement-rollback');
    };
    const writeTurn: RetainedAggregateWriteTurn = {
      onReferenceFault,
      onStatementRejected: rejectWrite,
      beforePersistence: () => {
        persisting = true;
      },
    };
    try {
      const result = runRuleSteps(
        this.rules,
        aggregateWriteSteps(
          this.db,
          this.functionId,
          input,
          this,
          accepted,
          check,
          undefined,
          undefined,
          undefined,
          undefined,
          check ? undefined : writeTurn,
          check ? { ...image, ...removal, accepted, onReferenceFault } : undefined,
        ),
      );
      if (!check && result.rejectionCode !== '99') this.rules.mergeReturnMap({ RETURN_CODE: '20' });
      if (ending.isClosed()) {
        ending.rewind();
        return {};
      }
      if (check) this.retainWriteOffer(accepted, true, true);
      // Check the transfer before merge even on the successful code-20 tail.
      validateReturnMap(this.rules.snapshotMaps(true).returnMap, this.functionId);
      return {
        checkpoint: true,
        retire: !check,
        value: check ? { kind: 'checked' } : { kind: 'updated', key: result.key },
      };
    } catch (error) {
      // This host-generated condition is a native exception at the detail
      // statement, not an input diagnostic or a metadata/ownership fault.
      if (persisting && error instanceof GeneratedUpdateCounterError && this.db.isTransaction) {
        rejectWrite(error);
        return {};
      }
      if (isTerminalHostError(error)) throw error;
      if (isOrdinaryScriptFault(error)) {
        ending.onFault(error);
        return {};
      }
      if (persisting) {
        if (
          error instanceof StorageError &&
          [409, 422].includes(error.status) &&
          this.db.isTransaction
        ) {
          rejectWrite(error);
          return {};
        }
        throw error;
      }
      if (isAggregateCheckDiagnostic(error)) {
        if (ending.isClosed()) {
          ending.rewind();
          return {};
        }
        this.retainWriteOffer(accepted, check, false);
        validateReturnMap(this.rules.snapshotMaps(true).returnMap, this.functionId);
        return {
          checkpoint: true,
          value: {
            kind: 'invalid',
            message: error.message,
            ...(error.field && { field: error.field }),
          },
        };
      }
      if (error instanceof StorageError && [409, 422].includes(error.status) && !ending.isClosed())
        return {
          value: {
            kind: 'invalid',
            message: error.message,
            ...(error.field && { field: error.field }),
          },
        };
      throw error;
    }
  }

  private retainWriteOffer(accepted: AppAggregate, checkOnly: boolean, completed: boolean) {
    // Reconciliation getters are not part of the checked program. Keep their
    // speculative writes separate from the normal-end CHECK publication.
    const endRecoveryPreview =
      !completed || checkOnly ? beginTransactionPreview(this.db) : undefined;
    try {
      this.rules.projectOffer(() => this.retainAccepted(accepted));
    } finally {
      endRecoveryPreview?.();
    }
  }
  write(input: AggregateWrite, checkOnly = false, onCheckPublish?: () => void) {
    // Only validated user input may become the baseline for a newly disabled field.
    // Keep the original snapshot intact for revision/membership conflict detection.
    const accepted = structuredClone(this.accepted);
    // SQLite rolls back rows, versions and history; session attributes are in memory
    // on the same bound object published to this owner. Restore that object on a
    // failed attempt while retaining the frame/offer for a corrected retry.
    const session = runtimeSession(this.db);
    const checkpoint = structuredClone(session);
    let failed = false;
    const endPreview = checkOnly ? beginTransactionPreview(this.db) : undefined;
    try {
      let publishCheck = false;
      const written = transaction(this.db, () => {
        let removalCheckpointed = false;
        const turn: RemovalTurn | undefined =
          checkOnly && input.rows.some((row) => row.operation === 'delete')
            ? {
                beforeRow: () => this.db.exec('SAVEPOINT aggregate_removal'),
                afterRow: (admitted) =>
                  this.db.exec(
                    (admitted ? '' : 'ROLLBACK TO aggregate_removal; ') +
                      'RELEASE aggregate_removal',
                  ),
                onWrite: () => {
                  endTransaction(this.db, true);
                  removalCheckpointed = true;
                  this.db.exec('BEGIN IMMEDIATE; SAVEPOINT aggregate_check');
                  onCheckPublish?.();
                },
              }
            : undefined;
        if (checkOnly) this.db.exec('SAVEPOINT aggregate_check');
        let completed = false;
        let terminal = false;
        try {
          const result = runRuleSteps(
            this.rules,
            aggregateWriteSteps(
              this.db,
              this.functionId,
              input,
              this,
              accepted,
              checkOnly,
              undefined,
              undefined,
              undefined,
              turn,
            ),
          );
          publishCheck = checkOnly && !removalCheckpointed && result.wroteSummary === true;
          completed = true;
          return { key: result.key, updated: true as const };
        } catch (error) {
          terminal = isTerminalHostError(error);
          throw error;
        } finally {
          if (!terminal && (checkOnly || !completed))
            this.retainWriteOffer(accepted, checkOnly, completed);
          if (checkOnly && completed)
            this.db.exec(
              (publishCheck ? '' : 'ROLLBACK TO aggregate_check; ') + 'RELEASE aggregate_check',
            );
        }
      });
      if (publishCheck) onCheckPublish?.();
      return written;
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (checkOnly || failed) restoreRuntimeSession(session, checkpoint);
      endPreview?.();
    }
  }
}

/** Detect membership changes without replaying read rules (including evaluated reference predicates).
 * Reference tables are conservatively guarded: a changed join can alter predicate membership. */
function aggregateDetailRecords(
  db: DatabaseSync,
  functionId: string,
  header: RecordValues,
): AppRecord[] {
  const { document, fn, table, headerTable, detail } = aggregateContext(db, functionId);
  const query = compileQuery(
    db,
    document,
    table,
    detailFunction(fn, detail),
    {},
    detailCondition(headerTable, table, detail, header),
  );
  const statement = db.prepare(
    'SELECT ' +
      runtimeReadProjection(db, document, table) +
      ' FROM ' +
      query.from +
      query.where +
      ' ORDER BY ' +
      primaryKey(table).map(quote).join(', '),
  );
  statement.setReadBigInts(true);
  return statement.all(...query.params).map((row) => record(db, document, table, row));
}

function aggregateSelectedDetailKeys(
  db: DatabaseSync,
  functionId: string,
  candidates: AppRecord[],
  header: RecordValues,
): string[] | undefined {
  const { document, fn, table, headerTable, detail } = aggregateContext(db, functionId);
  const hasReadRules = (scripts: typeof fn.scripts) =>
    scripts.some((script) => hasRuleEvent(script, 'AR') || hasRuleEvent(script, 'BR'));
  if (
    hasReadRules(table.scripts) ||
    hasReadRules(detail.scripts) ||
    hasReadRules(fn.scripts) ||
    hasReadRules(headerTable.scripts)
  )
    return;
  const query = compileQuery(
    db,
    document,
    table,
    detailFunction(fn, detail),
    {},
    detailCondition(headerTable, table, detail, header),
  );
  const keys = primaryKey(table);
  if (!keys.length) return;
  const keyIdentity = (key: RecordValues) =>
    JSON.stringify(keys.map((id) => comparableSqlValue(boundValue(table, id, key[id] ?? null))));
  const physical = db.prepare(
    'SELECT ' +
      keys.map((id) => quote(FIXED_WHERE_ALIAS) + '.' + quote(id)).join(', ') +
      ' FROM ' +
      query.from +
      query.where,
  );
  physical.setReadBigInts(true);
  const selectedKeys = new Set(
    physical
      .all(...query.params)
      .map((row) => JSON.stringify(keys.map((id) => comparableSqlValue(row[id] as SQLInputValue)))),
  );
  const references = new Map<
    string,
    {
      reference: NonNullable<NonNullable<ReturnType<typeof sourceField>>['reference']>;
      target: ModelTable;
      fields: Set<string>;
    }
  >();
  for (const column of query.evaluated?.columns ?? query.retainedOrder.columns) {
    if (column.source.split('.').length > 2) return;
    const resolved = sourceField(document, table, column.source);
    if (!resolved || resolved.field.virtual) return;
    const reference = resolved.reference;
    if (!reference) continue;
    const target = resolved.table;
    const keys = referenceKeyFields(reference, target);
    if (
      keys.length !== reference.fields.length ||
      !keys.length ||
      reference.fields.some((id) => table.fields.find((field) => field.id === id)?.virtual) ||
      keys.some((id) => target.fields.find((field) => field.id === id)?.virtual)
    )
      return;
    const alias = reference.alias || reference.target;
    const entry = references.get(alias) ?? { reference, target, fields: new Set<string>() };
    entry.fields.add(resolved.field.id);
    references.set(alias, entry);
  }
  const resolvedRows = candidates
    .filter((candidate) => selectedKeys.has(keyIdentity(candidate.key)))
    .map((candidate) => {
      const scope: RecordValues = Object.fromEntries(
        table.fields.map((field) => [
          table.id + '.' + field.id,
          candidate.values[field.id] ?? null,
        ]),
      );
      for (const [alias, { reference, target, fields }] of references) {
        const keys = referenceKeyFields(reference, target);
        const predicate = compileReferencePredicate(db, target, reference, document);
        const statement = db.prepare(
          'SELECT ' +
            runtimeReadProjection(db, document, target, fields) +
            ' FROM ' +
            referenceTable(db, document, target) +
            ' AS ' +
            quote(FIXED_WHERE_ALIAS) +
            ' WHERE ' +
            keys.map((id) => quote(id) + ' = ?').join(' AND ') +
            (predicate.sql ? ' AND ' + predicate.sql : ''),
        );
        statement.setReadBigInts(true);
        const values = reference.fields.map((id) => {
          const source = id.includes('.') ? id : table.id + '.' + id;
          return candidate.values[source] ?? candidate.values[id] ?? null;
        });
        const params = keys.map((id, index) =>
          values[index] == null ? null : boundValue(target, id, values[index]),
        );
        const row = statement.get(...params, ...predicate.params);
        for (const id of fields) {
          const field = target.fields.find((item) => item.id === id)!;
          scope[alias + '.' + id] = row ? wire(row[id], field.type === 'CHAR') : null;
        }
      }
      return { candidate, scope };
    });
  const steps = query.selectionAt();
  return resolvedRows
    .filter(({ candidate, scope }) =>
      selectEvaluatedSteps(candidate, steps, scope, (values, reflection) =>
        Object.assign(values, reflection),
      ),
    )
    .map(({ candidate }) => keyIdentity(candidate.key));
}

function aggregateMembership(db: DatabaseSync, functionId: string, header: RecordValues) {
  const { document, fn, table, headerTable, detail } = aggregateContext(db, functionId);
  const query = compileQuery(
    db,
    document,
    table,
    detailFunction(fn, detail),
    {},
    detailCondition(headerTable, table, detail, header),
  );
  const read = (sql: string, params: SQLInputValue[] = []) => {
    const statement = db.prepare(sql);
    statement.setReadBigInts(true);
    return statement.all(...params);
  };
  const related = new Set<string>();
  const visit = (current: ModelTable) => {
    for (const reference of current.references) {
      if (related.has(reference.target)) continue;
      related.add(reference.target);
      const target = document.tables.find((item) => item.id === reference.target);
      if (target) visit(target);
    }
  };
  visit(table);
  const rows = [
    read(
      'SELECT ' +
        runtimeReadProjection(db, document, table) +
        ' FROM ' +
        query.from +
        query.where +
        ' ORDER BY ' +
        primaryKey(table).map(quote).join(', '),
      query.params,
    ),
    ...[...related].sort().map((id) =>
      read(
        'SELECT ' +
          runtimeReadProjection(
            db,
            document,
            document.tables.find((item) => item.id === id)!,
          ) +
          ' FROM ' +
          referenceTable(
            db,
            document,
            document.tables.find((item) => item.id === id)!,
          ) +
          ' ORDER BY ' +
          primaryKey(document.tables.find((item) => item.id === id)!)
            .map(quote)
            .join(', '),
      ),
    ),
  ];
  return createHash('sha256')
    .update(
      JSON.stringify(rows, (_, value) => (typeof value === 'bigint' ? value.toString() : value)),
    )
    .digest('hex');
}

/** Activate checked header input on retained header guest objects before detail/query BC/AR. */
export function aggregateAdditionHeaderScope(frame: AggregateFrame, input: RecordValues) {
  const { headerTable } = aggregateContext(frame.db, frame.functionId);
  const scope = {
    ...frame.snapshot.header.values,
    ...frame.offer.header.values,
    ...Object.fromEntries(
      Object.entries(input).map(([id, value]) => [headerTable.id + '.' + id, value]),
    ),
  };
  frame.rules.transferScope(frame.snapshot.header.values, scope);
  frame.rules.applyInput(headerTable, localValues(headerTable, scope), scope);
  return scope;
}

/** Additive row-source adapter: same typed query/reference/filter machinery as normal lists. */
export function aggregateAdditionSource(...args: Parameters<typeof aggregateAdditionSourceSteps>) {
  return runRuleSteps(args[0].rules, aggregateAdditionSourceSteps(...args));
}
export function aggregateAdditionSourceAsync(
  ...args: Parameters<typeof aggregateAdditionSourceSteps>
) {
  if (!args[0].rules.interactive) return Promise.resolve(aggregateAdditionSource(...args));
  return runRuleStepsAsync(args[0].rules, aggregateAdditionSourceSteps(...args));
}
function* aggregateAdditionSourceSteps(
  frame: AggregateFrame,
  list: AddRowList,
  draft: AggregateAdditionDraft,
  query: RuntimeQuery,
): RuleSteps<AppPage> {
  const { document, fn, headerTable } = aggregateContext(frame.db, frame.functionId);
  assertAggregateFresh(frame.db, frame);
  const sourceTable = document.tables.find((item) => item.id === list.table);
  if (!sourceTable) fail('行追加候補テーブルがありません。');
  const table = { ...sourceTable, fields: runtimeTableFields(frame.db, document, sourceTable) };
  const header = aggregateAdditionHeaderScope(frame, draft.header);
  const scoped: ModelFunction = {
    ...fn,
    type: 'XF300',
    table: table.id,
    fields: [],
    columns: list.columns,
    filters: list.filters,
    scripts: [],
    details: [],
    attributes: { FixedWhere: list.fixedWhere, OrderBy: list.orderBy },
  };
  const physicalLinks = list.headerMapping.flatMap(({ from, to }) => {
    const source = sourceField(document, headerTable, from);
    const target = sourceField(document, table, to);
    if (!source || !target) fail('行追加候補のキー対応を確認してください。');
    const qualified =
      (source.reference ? source.reference.alias || source.reference.target : source.table.id) +
      '.' +
      source.field.id;
    const value = header[qualified];
    if (value == null) fail('行追加候補の見出し項目が空です: ' + from);
    return target.reference || target.field.virtual ? [] : [{ id: target.field.id, value }];
  });
  const condition = physicalLinks.length
    ? {
        sql: physicalLinks.map(({ id }) => quote(id) + ' = ?').join(' AND '),
        params: physicalLinks.map(({ id, value }) => boundValue(table, id, value)),
      }
    : undefined;
  const page = yield* listRecordSteps(
    frame.db,
    frame.rules,
    document,
    table,
    scoped,
    { ...query, offset: 0 },
    condition,
    header,
    false,
    1000,
    false,
    'AR',
    undefined,
    true,
  );
  page.records = page.records.filter((row) =>
    list.headerMapping.every(({ from, to }) => {
      const field = sourceField(document, table, to)?.field;
      const headerField = sourceField(document, headerTable, from);
      const sourceFieldDefinition = sourceField(document, table, to);
      const qualify = (resolved: NonNullable<typeof headerField>) =>
        (resolved.reference
          ? resolved.reference.alias || resolved.reference.target
          : resolved.table.id) +
        '.' +
        resolved.field.id;
      const value = header[headerField ? qualify(headerField) : from];
      if (!field || value == null || !sourceFieldDefinition) return false;
      return (
        normalizeFieldValue(field, value) ===
        normalizeFieldValue(field, row.values[qualify(sourceFieldDefinition)] ?? null)
      );
    }),
  );
  page.total = page.records.length;
  return page;
}

/** Validate retained input without running save events or creating another persistence path. */
export function validateAggregateAdditionDraft(
  frame: AggregateFrame,
  draft: AggregateAdditionDraft,
  observeRow?: (row: AppRecord) => void,
) {
  assertAggregateFresh(frame.db, frame, observeRow);
  assertAggregateDraftFields(frame, draft);
}

function assertAggregateDraftFields(frame: AggregateFrame, draft: AggregateAdditionDraft) {
  const { fn, table, headerTable, detail } = aggregateContext(frame.db, frame.functionId);
  assertOfferedFields(headerTable, fn.fields, frame.offer.header, draft.header);
  const links = Object.fromEntries(
    detailKeyMapping(headerTable, table, detail).map((p) => [
      p.detail,
      frame.snapshot.header.values[headerTable.id + '.' + p.header] ?? null,
    ]),
  );
  const seen = new Set<string>();
  const existing = new Set<string>();
  const fingerprint = (key: RecordValues) =>
    JSON.stringify(
      primaryKey(table).map((id) => comparableSqlValue(boundValue(table, id, key[id] ?? null))),
    );
  for (const row of draft.rows) {
    if (row.operation === 'create') {
      const previous = row.rowId ? frame.rowPreviews.get(row.rowId) : undefined;
      if (row.rowId && (!previous || seen.has(row.rowId)))
        fail('新しい明細の入力状態を読み直してください。');
      if (row.rowId) seen.add(row.rowId);
      assertNewRowInput(
        table,
        detail.columns,
        row.values,
        links,
        previous?.offer.fieldStates,
        previous?.offer.values,
      );
    } else {
      const key = fingerprint(row.key ?? {});
      const previous = frame.offer.rows.find((item) => fingerprint(item.key) === key);
      if (!previous || previous.revision !== row.revision)
        fail('表示された明細を読み直してください。');
      if (existing.has(key)) fail('同じ明細が重複しています。');
      existing.add(key);
      assertOfferedFields(table, detail.columns, previous, row.values);
    }
  }
  if (existing.size !== frame.offer.rows.length)
    fail('読み込んだ明細が不足しています。削除する行は削除として指定してください。');
}

/** Trusted mapped input feeds the same BC reference/offer path used by previewRow and write. */
export function stageAggregateAddition(...args: Parameters<typeof stageAggregateAdditionSteps>) {
  return runRuleSteps(args[0].rules, stageAggregateAdditionSteps(...args));
}
export function stageAggregateAdditionAsync(
  ...args: Parameters<typeof stageAggregateAdditionSteps>
) {
  if (!args[0].rules.interactive) return Promise.resolve(stageAggregateAddition(...args));
  return runRuleStepsAsync(args[0].rules, stageAggregateAdditionSteps(...args));
}
function* stageAggregateAdditionSteps(
  frame: AggregateFrame,
  draft: AggregateAdditionDraft,
  mapped: RecordValues[],
): RuleSteps<AggregateAddedRow[]> {
  const { document, fn, table, headerTable, detail } = aggregateContext(frame.db, frame.functionId);
  validateAggregateAdditionDraft(frame, draft);
  if (draft.rows.length + mapped.length > 1000 || frame.rowPreviews.size + mapped.length > 1000)
    fail('明細は1000行までです。');
  const links = Object.fromEntries(
    detailKeyMapping(headerTable, table, detail).map((p) => [
      p.detail,
      frame.snapshot.header.values[headerTable.id + '.' + p.header] ?? null,
    ]),
  );
  const identity = (values: RecordValues) => {
    let generated = false;
    const keys = primaryKey(table).map((key) => {
      const field = table.fields.find((f) => f.id === key)!;
      if (values[key] == null && (autoNumberId(field) || recordAutoDetailField(table) === key)) {
        generated = true;
        return null; // Numbering belongs to the existing save adapter, not row addition.
      }
      return normalizeFieldValue(field, values[key] ?? null, true);
    });
    return generated ? undefined : JSON.stringify(keys);
  };
  const seen = new Set(
    draft.rows
      .filter((row) => row.operation !== 'delete')
      .map((row) => identity({ ...row.key, ...row.values }))
      .filter((key): key is string => key !== undefined),
  );
  const headerScope = aggregateAdditionHeaderScope(frame, draft.header);
  const added: AggregateAddedRow[] = [];
  const numberField = recordAutoDetailField(table);
  const initialNumber = frame.newRowNumber(draft.rows);
  let nextNumber = numberField ? BigInt(initialNumber[numberField]!) : 0n;
  for (const values of mapped) {
    // Native :2032 then :2091: initialize the counter before trusted returnFieldMap overrides.
    // The group increments its draft counter independently of an explicitly mapped key.
    const input: RecordValues = numberField ? { [numberField]: String(nextNumber++) } : {};
    const referenceSeeds: RecordValues = {};
    for (const [source, value] of Object.entries(values)) {
      const resolved = sourceField(document, table, source);
      if (!resolved) fail('行追加の対応先が不正です: ' + source);
      const key = resolved.field.id;
      if (resolved.reference) {
        referenceSeeds[(resolved.reference.alias || resolved.reference.target) + '.' + key] =
          normalizeFieldValue(resolved.field, value);
        continue;
      }
      input[key] = normalizeFieldValue(resolved.field, value);
      if (
        Object.hasOwn(links, key) &&
        normalizeFieldValue(resolved.field, links[key]!) !== input[key]
      )
        fail('行追加の所属見出しが異なります。');
    }
    Object.assign(input, links);
    // Destination seeds belong to the detail scope, not ambient header data.
    const initialScope = { ...nonlocalValues(document, table, headerScope), ...referenceSeeds };
    const scope = yield* referenceSteps(
      frame.db,
      frame.rules,
      document,
      table,
      input,
      detailFunction(fn, detail),
      headerScope,
      'BC',
      undefined,
      undefined,
      initialScope,
    );
    const local = localValues(table, scope);
    const key = identity(local);
    if (key !== undefined) {
      if (seen.has(key)) fail('追加する明細のキーが重複しています。');
      seen.add(key);
    }
    added.push({
      rowId: randomUUID(),
      version: 0,
      values: local,
      offer: {
        key: {},
        revision: '',
        values: scope,
        fieldStates: offeredStates(frame.rules, scope),
      },
    });
  }
  // All-or-nothing staged publication: malformed/duplicate later rows never add a prefix.
  frame.acceptHeader();
  for (const row of added)
    frame.rowPreviews.set(row.rowId, {
      scope: row.offer.values,
      offer: row.offer,
      accepted: structuredClone(row.offer),
      version: 0,
      initialized: true,
    });
  return structuredClone(added);
}

/** Verify the offered raw revisions without replaying the frame's read/BU scripts. */
function assertAggregateFresh(
  db: DatabaseSync,
  frame: AggregateFrame,
  observeRow?: (row: AppRecord) => void,
) {
  if (frame.membership === undefined)
    throw terminalHostError(
      new StorageError(
        '明細または参照テーブルを読み取れませんでした。再度画面を開いてください。',
        409,
      ),
    );
  frame.assertDefinition();
  const { document, fn, table, headerTable, detail } = aggregateContext(db, frame.functionId);
  const offered = frame.snapshot;
  const changed = () =>
    new StorageError(
      '見出しまたは明細が別の画面で変更されています。入力は保持しています。最新版を確認してください。',
      409,
    );
  try {
    if (aggregateMembership(db, frame.functionId, offered.header.values) !== frame.membership)
      throw changed();
    if (
      record(
        db,
        document,
        headerTable,
        rawRecord(db, document, headerTable, offered.header.key, fn),
      ).revision !== offered.header.revision
    )
      throw changed();
    for (const row of offered.rows) {
      const live = record(
        db,
        document,
        table,
        rawRecord(db, document, table, row.key, detailFunction(fn, detail)),
      );
      if (live.revision !== row.revision) throw changed();
      observeRow?.(live);
    }
    const query = compileQuery(
      db,
      document,
      table,
      detailFunction(fn, detail),
      {},
      detailCondition(headerTable, table, detail, offered.header.values),
    );
    if (!query.evaluated) {
      const statement = db.prepare(
        'SELECT ' +
          runtimeReadProjection(db, document, table) +
          ' FROM ' +
          query.from +
          query.where,
      );
      statement.setReadBigInts(true);
      const raw = statement.all(...query.params);
      const keys = primaryKey(table);
      const fingerprint = (values: RecordValues) =>
        JSON.stringify(
          keys.map((id) => comparableSqlValue(boundValue(table, id, values[id] ?? null))),
        );
      const existing = new Set(offered.rows.map((row) => fingerprint(row.key)));
      if (
        raw.length !== existing.size ||
        raw.some(
          (row) =>
            !existing.has(
              fingerprint(
                Object.fromEntries(
                  keys.map((id) => [
                    id,
                    wire(row[id], table.fields.find((field) => field.id === id)?.type === 'CHAR'),
                  ]),
                ),
              ),
            ),
        )
      )
        throw changed();
    }
  } catch (error) {
    if (error instanceof StorageError && error.status === 404) throw changed();
    throw error;
  }
}
/** Ignore unchanged client echoes of either the trusted input or current server calculation.
 * They must not reload a pre-CHECK value over a retained guest cell/variant pair.
 * A current offer identity distinguishes intentional editable reverts from stale/legacy echoes. */
function aggregateInputEdits(
  table: ModelTable,
  offer: AppRecord,
  accepted: AppRecord,
  input: RecordValues,
  currentOffer = false,
  binaryInputs: string[] = [],
): RecordValues {
  const explicitBinary = new Set(binaryInputs);
  return Object.fromEntries(
    Object.entries(input).filter(([id, value]) => {
      const source = table.id + '.' + id;
      if (explicitBinary.has(id)) return true;
      // Editable CLOB echoes are setters even when raw text is unchanged: the
      // physical getter currently holds JDBC object text. Keep stale/protected
      // echoes under the ordinary offer policy, not a new blanket override.
      if (
        currentOffer &&
        value === offer.values[source] &&
        offer.fieldStates?.[source]?.editable &&
        offer.fieldStates[source]?.enabled &&
        table.fields.some(
          (field) =>
            field.id === id &&
            field.type === 'CLOB' &&
            !field.virtual &&
            field.attributes.NoUpdate !== 'T' &&
            !primaryKey(table).includes(id),
        )
      )
        return true;
      // Presence of an explicit physical NULL is meaningful in XF310: a DB-read
      // NULL has different getter/change semantics from a submitted NULL setter.
      if (
        value === null &&
        offer.values[source] === null &&
        accepted.values[source] === null &&
        table.fields.some((field) => field.id === id && !field.virtual)
      )
        return true;
      return value !== offer.values[source] && (currentOffer || value !== accepted.values[source]);
    }),
  );
}
function assertAggregateBinaryInputs(
  table: ModelTable,
  fields: ScreenField[],
  values: RecordValues,
  markers: string[] = [],
  offer?: AppRecord,
  create = false,
) {
  if (new Set(markers).size !== markers.length) fail('同じバイナリ項目は重複して指定できません。');
  for (const id of markers) {
    const field = table.fields.find((item) => item.id === id);
    const source = table.id + '.' + id;
    const control = fields.find((item) => item.source === source);
    const state = offer?.fieldStates?.[source];
    if (
      !field ||
      !nativeBinaryType(field.type) ||
      field.virtual ||
      !Object.hasOwn(values, id) ||
      !control?.visible ||
      /(?:^|,)(?:HIDDEN|NO_EDIT|NON_EDITABLE)(?:,|$)/.test(control.options) ||
      field.attributes.NoUpdate === 'T' ||
      (!create && primaryKey(table).includes(id)) ||
      (state &&
        (!state.enabled || (!state.editable && !(create && primaryKey(table).includes(id)))))
    )
      fail('変更できないバイナリ項目です: ' + source, source);
  }
}
function stageAcceptedInput(table: ModelTable, offered: AppRecord, values: RecordValues) {
  for (const [id, value] of Object.entries(values)) {
    const field = table.fields.find((item) => item.id === id && !item.virtual);
    if (!field) continue;
    // An invalid number/required value did not pass input validation, even if
    // another field's rule ran first. Never make it a trusted retry baseline.
    try {
      normalizeFieldValue(field, value, primaryKey(table).includes(id));
    } catch (error) {
      if (error instanceof StorageError) continue;
      throw error;
    }
    offered.values[table.id + '.' + id] = value;
  }
}
export function writeApplicationAggregate(
  db: DatabaseSync,
  functionId: string,
  input: AggregateWrite,
  frame: AggregateFrame,
  accepted: AppAggregate,
) {
  return transaction(db, () =>
    runRuleSteps(frame.rules, aggregateWriteSteps(db, functionId, input, frame, accepted)),
  );
}
function aggregateCheckNumbering(db: DatabaseSync) {
  let end: ReturnType<typeof beginNumberingPreview> | undefined = beginNumberingPreview(
    db,
    'reversible',
  );
  const finish = (restore: boolean) => {
    const dispose = end;
    end = undefined;
    dispose?.(restore);
  };
  return {
    restore: () => finish(true),
    discard: () => finish(false),
    preferRestoreFailure(error: unknown) {
      if (isTerminalHostError(error)) return error;
      // Even a field veto must validate the actual provisional row before
      // recovery reads guest getters. The whole failed action still rolls back.
      try {
        finish(true);
      } catch (restoreError) {
        return terminalHostError(restoreError);
      }
      return error;
    },
  };
}

type VerifiedRemovalRows = { header: AppRecord; rows: Map<string, AppRecord> };
type RetainedRemovalFault = (phase: 'reference' | 'summary', error: RuleScriptError) => void;
/** All the gestures in one admitted request share this read image. Same-turn
 * SQL is not a new offer; this image never authorizes generated DML. */
type RetainedRemovalImage = Readonly<{
  verified: VerifiedRemovalRows;
  assertSameWriter: () => void;
}>;
type RetainedRemovalCheck = RetainedRemovalImage &
  Readonly<{
    accepted: AppAggregate;
    /** Present when BD/AS already bound the header edits. */
    header?: RecordValues;
    onReferenceFault?: (error: unknown) => void;
  }>;

function assertRetainedTableUpdate(table: ModelTable) {
  if (['T', 'true'].includes(table.attributes.NoUpdate ?? '')) fail('このテーブルは更新禁止です。');
}

const aggregateRowIdentity = (table: ModelTable, key: RecordValues) =>
  JSON.stringify(
    primaryKey(table).map((id) => comparableSqlValue(boundValue(table, id, key[id] ?? null))),
  );

function admitRetainedRemovalDraft(
  frame: AggregateFrame,
  draft: AggregateWrite,
  accepted: AppAggregate,
  image?: RetainedRemovalImage,
) {
  const { db, functionId } = frame;
  const { document, fn, table, headerTable, detail, revision } = aggregateContext(db, functionId);
  const identity = (key: RecordValues) => aggregateRowIdentity(table, key);
  if (
    draft.definitionRevision !== revision ||
    draft.revision !== frame.snapshot.revision ||
    draft.offerRevision !== frame.offerRevision ||
    aggregateRowIdentity(headerTable, draft.key) !==
      aggregateRowIdentity(headerTable, frame.snapshot.header.key)
  )
    throw new StorageError('一括編集の版が変更されています。', 409);
  assertMainWrite(db, document.id, table, fn.type);
  // The port validates dependencies on merge (including separate workspaces).
  // On the same pager data_version fences writes by a different connection,
  // without mistaking this epoch's own BD/CHECK SQL for a stale offer.
  const dataVersion = () => db.prepare('PRAGMA main.data_version').get()!.data_version;
  const version = image ? undefined : dataVersion();
  const assertSameWriter =
    image?.assertSameWriter ??
    (() => {
      if (dataVersion() !== version)
        throw new StorageError('明細が別の処理で変更されました。', 409);
    });
  assertSameWriter();
  const headerEdits = aggregateInputEdits(
    headerTable,
    frame.offer.header,
    frame.accepted.header,
    draft.header,
    true,
    draft.headerBinaryInputs,
  );
  assertAggregateBinaryInputs(
    headerTable,
    fn.fields,
    draft.header,
    draft.headerBinaryInputs,
    frame.offer.header,
  );
  const positions = new Map(frame.offer.rows.map((row, index) => [identity(row.key), index]));
  const edits = draft.rows.map((row) => {
    const index = row.key ? positions.get(identity(row.key)) : undefined;
    const before = index === undefined ? undefined : frame.offer.rows[index];
    const preview = row.rowId ? frame.rowPreviews.get(row.rowId) : undefined;
    if (row.operation === 'create' ? row.key || row.revision : row.rowId)
      fail('表示された明細を読み直してください。');
    assertAggregateBinaryInputs(
      table,
      detail.columns,
      row.values,
      row.binaryInputs,
      preview?.offer ?? before,
      row.operation === 'create',
    );
    const values = preview
      ? aggregateInputEdits(
          table,
          preview.offer,
          preview.accepted,
          row.values,
          true,
          row.binaryInputs,
        )
      : index !== undefined
        ? aggregateInputEdits(
            table,
            before!,
            frame.accepted.rows[index]!,
            row.values,
            true,
            row.binaryInputs,
          )
        : row.values;
    const key = row.key && identity(row.key);
    const queued = key && frame.removedRows.get(key);
    if (row.operation === 'delete' && !image) {
      const staged = index === undefined ? undefined : structuredClone(accepted.rows[index]!);
      if (staged) stageAcceptedInput(table, staged, values);
      if (
        !queued ||
        !staged ||
        queued.signature !== JSON.stringify([row.revision, localValues(table, staged.values)])
      )
        fail('明細削除には現在の行の承認が必要です。');
    } else if (row.operation !== 'delete' && queued)
      fail('承認済みの明細行はこの操作で変更できません。');
    return { ...row, values };
  });
  const rows = new Map<string, AppRecord>();
  if (!image) {
    assertAggregateFresh(db, frame, (row) => rows.set(identity(row.key), row));
    assertAggregateDraftFields(frame, { header: headerEdits, rows: edits });
  }
  const verified: VerifiedRemovalRows = image?.verified ?? {
    header: record(
      db,
      document,
      headerTable,
      rawRecord(db, document, headerTable, frame.snapshot.header.key, fn),
    ),
    rows,
  };
  return { verified, assertSameWriter, headerEdits, positions, edits };
}

/** Validate all submitted fields before any embedded gesture can run BD.
 * Rule-calculated values, references and normal CHECK diagnostics still belong
 * to each live CHECK, not to this detached admission pass. */
function assertEmbeddedCheckAdmission(
  frame: AggregateFrame,
  image: ReturnType<typeof admitRetainedRemovalDraft>,
) {
  const { fn, table, headerTable, detail } = aggregateContext(frame.db, frame.functionId);
  const { verified, headerEdits, edits } = image;
  const header = {
    ...verified.header.values,
    ...localValues(headerTable, frame.offer.header.values),
    ...headerEdits,
  };
  assertRetainedTableUpdate(headerTable);
  assertWriteAdmission(
    { fn, table: headerTable },
    'update',
    headerEdits,
    header,
    verified.header,
    {},
    true,
  );
  const links = Object.fromEntries(
    detailKeyMapping(headerTable, table, detail).map(({ detail, header }) => [
      detail,
      frame.snapshot.header.values[headerTable.id + '.' + header] ?? null,
    ]),
  );
  const boundDetail = detailFunction(fn, detail);
  for (const row of edits) {
    if (row.operation === 'delete') continue; // already checked against its approval signature
    assertRetainedTableUpdate(table);
    const identity = row.key && aggregateRowIdentity(table, row.key);
    const before = identity ? verified.rows.get(identity)! : null;
    const offer = identity
      ? frame.offer.rows[image.positions.get(identity)!]
      : row.rowId
        ? frame.rowPreviews.get(row.rowId)?.offer
        : undefined;
    const values = {
      ...before?.values,
      ...(offer && localValues(table, offer.values)),
      ...row.values,
      ...links,
    };
    assertWriteAdmission(
      { fn: boundDetail, table },
      row.operation,
      row.values,
      values,
      before,
      links,
      true,
    );
  }
}

/** XF310:2176–2197: one selected gesture, not the UPDATE path. */
function* retainedRemovalSteps(
  frame: AggregateFrame,
  draft: AggregateWrite,
  rowIndex: number,
  accepted: AppAggregate,
  fault: RetainedRemovalFault,
  image?: RetainedRemovalImage,
): RuleSteps<{
  rowKind: 'current' | 'new';
  revision: string;
  diagnostic?: FieldValidationError;
  approve: (closing: boolean) => { input: AggregateWrite; check: RetainedRemovalCheck };
}> {
  const { db, rules, functionId } = frame;
  const { document, fn, table, headerTable, detail } = aggregateContext(db, functionId);
  const selected = draft.rows[rowIndex];
  if (!selected || selected.operation === 'delete') fail('削除する明細行を選んでください。');
  assertRetainedTableUpdate(table);
  const { verified, assertSameWriter, headerEdits, positions, edits } = admitRetainedRemovalDraft(
    frame,
    draft,
    accepted,
    image,
  );
  stageAcceptedInput(headerTable, accepted.header, headerEdits);
  const header = aggregateAdditionHeaderScope(frame, headerEdits);
  const rowKey = selected.key && aggregateRowIdentity(table, selected.key);
  const index = rowKey === undefined ? undefined : positions.get(rowKey);
  const before = rowKey === undefined ? undefined : verified.rows.get(rowKey);
  const preview = selected.rowId ? frame.rowPreviews.get(selected.rowId) : undefined;
  const source = index === undefined ? preview?.scope : frame.snapshot.rows[index]!.values;
  const rowValues = edits[rowIndex]!.values;
  if (index !== undefined) stageAcceptedInput(table, accepted.rows[index]!, rowValues);
  else if (preview) stageAcceptedInput(table, preview.accepted, rowValues);
  const values = before
    ? { ...localValues(table, frame.offer.rows[index!]!.values), ...rowValues }
    : {
        ...localValues(table, preview?.offer.values ?? {}),
        ...rowValues,
        ...Object.fromEntries(
          detailKeyMapping(headerTable, table, detail).map(({ header: id, detail: key }) => [
            key,
            header[headerTable.id + '.' + id] ?? null,
          ]),
        ),
      };
  const scope = { ...source, ...nonlocalValues(document, table, header) };
  const boundDetail = detailFunction(fn, detail);
  if (source) rules.transferScope(source, scope);
  const initialized = !!before || !!preview?.initialized;
  if (!initialized) {
    Object.assign(values, frame.newRowNumber(draft.rows, selected.rowId));
    // NEW receives the same initial cell/old-value sentinels it has in the grid.
    rules.initialize(table, values, scope);
    rules.initializeOldForCreate(scope, table);
    if (preview) {
      rules.transferScope(scope, preview.scope);
      preview.initialized = true;
    }
  }
  const detailAliases = new Set([
    table.id,
    ...table.references.map((ref) => ref.alias || ref.target),
  ]);
  rules.clearErrors(scope, rules.sharedHeaderSources(scope));
  let countOfErrors = 0;
  let diagnostic: FieldValidationError | undefined;
  const count = (target: 'detail' | 'header') => {
    // XF310 counts only the respective owner collection, once per completed
    // group. Later groups clearing an earlier error cannot subtract it.
    const cells = target === 'header' ? header : scope;
    const sharedHeader = new Set(target === 'detail' ? rules.sharedHeaderSources(scope) : []);
    const states = rules.states(cells);
    for (const source of Object.keys(cells)) {
      if (
        target === 'detail' &&
        (sharedHeader.has(source) || !detailAliases.has(source.split('.')[0]!))
      )
        continue;
      const field = states[source.replace('.', '_')];
      if (!field?.invalid) continue;
      countOfErrors++;
      diagnostic ??= new FieldValidationError(
        field.error || field.warning || '入力を確認してください。',
        source,
      );
    }
  };
  const onReferenceFault = (error: unknown) => {
    if (!isOrdinaryScriptFault(error)) throw error;
    fault('reference', error);
  };
  try {
    yield* referenceSteps(
      db,
      rules,
      document,
      table,
      values,
      boundDetail,
      header,
      'BD',
      before?.values,
      undefined,
      scope,
      undefined,
      true,
      false,
      undefined,
      Object.keys(rowValues).map((id) => table.id + '.' + id),
      true,
      (_state, phase) => {
        if (
          phase &&
          [...table.scripts, ...boundDetail.scripts].some((script) =>
            matchesRuleEvent(script, 'BD', phase),
          )
        )
          count('detail');
      },
    );
  } catch (error) {
    onReferenceFault(error);
    rules.collectAfterScriptError(table, values, scope);
  }
  if (
    [...headerTable.scripts, ...fn.scripts].some((script) => matchesRuleEvent(script, 'BD', 'AS()'))
  ) {
    try {
      yield [
        headerTable,
        fn,
        localValues(headerTable, header),
        'BD',
        'AS()',
        verified.header.values,
        scope,
        undefined,
        false,
      ];
      count('header');
    } catch (error) {
      if (!isOrdinaryScriptFault(error)) throw error;
      // Unlike the detail reference helper, :2179 just logs and sets closing.
      // Preserve the count from the already finished detail phases.
      fault('summary', error);
      rules.collectAfterScriptError(headerTable, localValues(headerTable, header), scope);
    }
  }
  const rowKind = before ? 'current' : 'new';
  let used = false;
  return {
    rowKind,
    revision: createHash('sha256')
      .update(JSON.stringify([draft.offerRevision, rowIndex, selected]))
      .digest('hex'),
    diagnostic: before && countOfErrors !== 0 ? diagnostic : undefined,
    approve: (closing) => {
      if (used || (before && countOfErrors !== 0))
        throw terminalHostError(new Error('Unadmitted retained removal.'));
      // Check external changes before publishing the queue or adopting Yes.
      if (!closing) assertSameWriter();
      used = true;
      const input = { ...draft, rows: draft.rows.slice() };
      if (before) {
        const queued = {
          signature: JSON.stringify([
            selected.revision,
            localValues(table, accepted.rows[index!]!.values),
          ]),
          entry: {
            table,
            fn: boundDetail,
            operation: 'delete' as const,
            before,
            event: 'D' as const,
            values: localValues(table, scope),
            scope,
            scopeWrites: {},
          },
        };
        frame.removedRows.set(rowKey!, queued);
        input.rows[rowIndex] = { ...selected, operation: 'delete' };
      } else {
        input.rows.splice(rowIndex, 1);
        if (selected.rowId) frame.rowPreviews.delete(selected.rowId);
      }
      return {
        input,
        check: { accepted, header, verified, assertSameWriter, onReferenceFault },
      };
    },
  };
}

type RetainedAggregateWriteTurn = Readonly<{
  onReferenceFault: (error: unknown) => void;
  onStatementRejected: (error: Error) => void;
  beforePersistence: () => void;
}>;

/** The client supplies values/revisions, never the order of approved removals. */
function retainedRemovalOrder<T>(frame: AggregateFrame, rows: T[], key: (row: T) => string) {
  const position = new Map(Array.from(frame.removedRows.keys(), (id, index) => [id, index]));
  // Unapproved rows are still validated (and refused), not silently dropped.
  const indexOf = (row: T) => position.get(key(row)) ?? position.size;
  return rows.sort((a, b) => indexOf(a) - indexOf(b));
}

function retainedRemovalEntry(rules: RuleExecution, queued: PreparedWrite): PreparedWrite {
  const scope = { ...queued.scope };
  rules.transferScope(queued.scope, scope);
  return { ...queued, scope, values: { ...queued.values }, scopeWrites: { ...queued.scopeWrites } };
}

function* aggregateWriteSteps(
  db: DatabaseSync,
  functionId: string,
  input: AggregateWrite,
  frame: AggregateFrame,
  accepted: AppAggregate,
  checkOnly = false,
  rollbackConstraint?: (error: Error) => void,
  onBeforeUpdateFault?: (error: unknown) => void,
  onCheckHeaderFault?: (error: unknown, restoreNumbers: () => void) => void,
  turn?: RemovalTurn,
  nativeWrite?: RetainedAggregateWriteTurn,
  retainedRemoval?: RetainedRemovalCheck,
  rebaseCheckWrites = false,
): ReturnType<typeof aggregateWritePass> {
  function* ordinaryPass() {
    let numbering = checkOnly ? aggregateCheckNumbering(db) : undefined;
    const restoreNumbers = () => numbering?.restore();
    try {
      return yield* aggregateWritePass(
        db,
        functionId,
        input,
        frame,
        accepted,
        checkOnly,
        turn,
        onBeforeUpdateFault,
        onCheckHeaderFault &&
          ((error) => {
            onCheckHeaderFault(error, restoreNumbers);
            numbering = aggregateCheckNumbering(db);
          }),
        checkOnly ? restoreNumbers : undefined,
        rollbackConstraint,
        nativeWrite,
        retainedRemoval,
        rebaseCheckWrites,
      );
    } catch (error) {
      throw numbering?.preferRestoreFailure(error) ?? error;
    } finally {
      numbering?.discard();
    }
  }
  if (!checkOnly || !turn?.beforeRow) return yield* ordinaryPass();
  const { table } = aggregateContext(db, functionId);
  const keyOf = (key: RecordValues) =>
    JSON.stringify(
      primaryKey(table).map((id) => comparableSqlValue(boundValue(table, id, key[id] ?? null))),
    );
  const offerPositions = new Map(frame.offer.rows.map((row, index) => [keyOf(row.key), index]));
  const candidates = input.rows.flatMap((row, index) => {
    if (row.operation !== 'delete') return [];
    const key = keyOf(row.key ?? {});
    const indexInOffer = offerPositions.get(key);
    const queued = frame.removedRows.get(key);
    if (!queued || indexInOffer === undefined) return [index];
    const staged = structuredClone(accepted.rows[indexInOffer]!);
    stageAcceptedInput(
      table,
      staged,
      aggregateInputEdits(
        table,
        frame.offer.rows[indexInOffer]!,
        frame.accepted.rows[indexInOffer]!,
        row.values,
        input.offerRevision !== undefined && input.offerRevision === frame.offerRevision,
        row.binaryInputs,
      ),
    );
    return queued.signature === JSON.stringify([row.revision, localValues(table, staged.values)])
      ? []
      : [index];
  });
  // A queued row no longer owns a removal journal. The ordinary CHECK must
  // still withdraw its provisional numbers before publishing summary writes.
  if (!candidates.length) return yield* ordinaryPass();
  function* pass(input: AggregateWrite) {
    let endNumbering: ReturnType<typeof beginNumberingPreview> | undefined;
    const end = (restore = false) => {
      const dispose = endNumbering;
      endNumbering = undefined;
      dispose?.(restore);
    };
    const wrap: RemovalTurn = {
      ...turn,
      beforeRow: () => {
        turn?.beforeRow?.();
        // Later SQL sees the provisional control row. On admission, remove
        // only the private mirror, before committing the business savepoint.
        endNumbering = beginNumberingPreview(db, 'reversible');
      },
      afterRow: (admitted) => {
        end(admitted);
        turn?.afterRow?.(admitted);
      },
    };
    try {
      return yield* aggregateWritePass(
        db,
        functionId,
        input,
        frame,
        accepted,
        true,
        wrap,
        onBeforeUpdateFault,
        onCheckHeaderFault && ((error) => onCheckHeaderFault(error, () => end(true))),
        () => end(true),
        rollbackConstraint,
        undefined,
        undefined,
      );
    } catch (error) {
      if (!isTerminalHostError(error)) {
        try {
          end(true);
        } catch (restoreError) {
          throw terminalHostError(restoreError);
        }
      }
      throw error;
    } finally {
      end();
    }
  }
  if (candidates.length < 2) return yield* pass(input);
  // A batched Web draft represents individual removeRow gestures. Later
  // candidates stay in the grid for this row's automatic CHECK; already
  // admitted removals stay queued without rerunning their BD rules.
  const pending = new Set(candidates);
  let diagnostic: StorageError | undefined;
  let result: AggregateWriteResult | undefined;
  for (const index of candidates) {
    pending.delete(index);
    const round = {
      ...input,
      rows: input.rows.map((row, i) =>
        pending.has(i) ? { ...row, operation: 'update' as const } : row,
      ),
    };
    try {
      result = yield* pass(round);
      diagnostic = undefined;
    } catch (error) {
      if (!(error instanceof AggregateAutomaticCheckDiagnostic)) throw error;
      if (!error.admitted) throw error;
      diagnostic = error;
    }
  }
  if (diagnostic) throw diagnostic;
  return result!;
}

class AggregateAutomaticCheckDiagnostic extends StorageError {
  constructor(
    error: StorageError,
    readonly admitted: boolean,
  ) {
    super(error.message, error.status, error.field);
  }
}

/** A CHECK that reached its native diagnostic exit, not an arbitrary input 422. */
export function isAggregateCheckDiagnostic(error: unknown): error is StorageError {
  return error instanceof AggregateAutomaticCheckDiagnostic;
}

type AggregateWriteResult = {
  key: RecordValues;
  updated: boolean;
  rejectionCode?: '99' | '20';
  wroteSummary?: boolean;
};

function* aggregateWritePass(
  db: DatabaseSync,
  functionId: string,
  input: AggregateWrite,
  frame: AggregateFrame,
  accepted: AppAggregate,
  checkOnly = false,
  turn?: RemovalTurn,
  onBeforeUpdateFault?: (error: unknown) => void,
  onCheckHeaderFault?: (error: unknown) => void,
  restoreCheckNumbers?: () => void,
  rollbackConstraint?: (error: Error) => void,
  nativeWrite?: RetainedAggregateWriteTurn,
  retainedRemoval?: RetainedRemovalCheck,
  rebaseCheckWrites = false,
): RuleSteps<AggregateWriteResult> {
  const ctx = aggregateContext(db, functionId);
  const { document, revision, fn, table, headerTable, detail } = ctx;
  const checkWritesBefore = rebaseCheckWrites ? aggregateSqlChanges(db) : undefined;
  assertMainWrite(db, document.id, headerTable, fn.type);
  if (input.rows.length) assertMainWrite(db, document.id, table, fn.type);
  if (!retainedRemoval && input.rows.some((row) => row.operation === 'delete'))
    preflightDeleteGraph(db, document, table);
  retainedRemoval?.assertSameWriter();
  const rules = frame.rules;
  const currentOffer =
    input.offerRevision !== undefined && input.offerRevision === frame.offerRevision;
  if (revision !== input.definitionRevision)
    throw new StorageError('実行中の定義が変更されています。最新の画面を開いてください。', 409);
  const current = structuredClone(frame.snapshot);
  const keyText = (key: RecordValues) =>
    JSON.stringify(
      primaryKey(table).map((id) => comparableSqlValue(boundValue(table, id, key[id] ?? null))),
    );
  // A caller's pending detail edits (or inserts) can be part of the verified
  // offer. The closing CHECK validates those retained rows even after rollback.
  const checkedRows =
    retainedRemoval?.verified.rows ??
    ((checkOnly && onCheckHeaderFault) || nativeWrite ? new Map<string, AppRecord>() : undefined);
  if (!retainedRemoval)
    assertAggregateFresh(
      db,
      frame,
      checkedRows && ((row) => checkedRows.set(keyText(row.key), row)),
    );
  if (rebaseCheckWrites) frame.captureRetainedCheckDetailKeys();
  const verifiedHeader = retainedRemoval?.verified.header;
  rules.transferScope(frame.snapshot.header.values, current.header.values);
  for (let index = 0; index < current.rows.length; index++)
    rules.transferScope(frame.snapshot.rows[index]!.values, current.rows[index]!.values);
  if (input.revision !== current.revision)
    throw new StorageError(
      '見出しまたは明細が別の画面で変更されています。入力は保持しています。最新版を確認してください。',
      409,
    );
  assertAggregateBinaryInputs(
    headerTable,
    fn.fields,
    input.header,
    input.headerBinaryInputs,
    frame.offer.header,
  );
  const headerInput = retainedRemoval?.header
    ? {}
    : aggregateInputEdits(
        headerTable,
        frame.offer.header,
        frame.accepted.header,
        input.header,
        currentOffer,
        input.headerBinaryInputs,
      );
  assertOfferedFields(headerTable, fn.fields, frame.offer.header, headerInput);
  stageAcceptedInput(headerTable, accepted.header, headerInput);
  const headerScope = {
    ...current.header.values,
    ...frame.offer.header.values,
    ...retainedRemoval?.header,
  };
  rules.transferScope(current.header.values, headerScope);
  // removeRow publishes header edits and runs BD/AS before its automatic CHECK.
  // Reset the previous attempt's header veto before testing a different row.
  // Do not run header BU merely to construct the context for those removals.
  rules.clearErrors(headerScope);
  if (input.rows.some((row) => row.operation === 'delete'))
    rules.applyInput(
      headerTable,
      { ...localValues(headerTable, headerScope), ...headerInput },
      headerScope,
    );
  let header: PreparedWrite = {
    table: headerTable,
    fn,
    operation: 'update',
    event: 'U',
    values: localValues(headerTable, headerScope),
    before: current.header,
    scope: headerScope,
    scopeWrites: {},
  };
  let headerPrepared = false;
  let checkHeaderFailed = false;
  let writeReferenceRewound = false;
  const referenceFault = nativeWrite?.onReferenceFault ?? retainedRemoval?.onReferenceFault;
  const onWriteReferenceFault =
    referenceFault &&
    ((error: unknown) => {
      referenceFault(error);
      writeReferenceRewound = true;
    });
  function* prepareHeader(): RuleSteps<void> {
    if (headerPrepared) return;
    headerPrepared = true;
    header = yield* prepareWriteSteps(
      db,
      rules,
      { ...ctx, table: headerTable },
      'update',
      {
        definitionRevision: revision,
        values: headerInput,
        key: current.header.key,
        revision: current.header.revision,
      },
      header.scope,
      {},
      true,
      true,
      true,
      undefined,
      checkOnly
        ? onCheckHeaderFault &&
            ((error) => {
              onCheckHeaderFault(error);
              checkHeaderFailed = true;
            })
        : onBeforeUpdateFault,
      verifiedHeader,
      onWriteReferenceFault,
      !!retainedRemoval,
    );
    for (const [source, refusal] of removalRefusals)
      rules.setFieldError(refusal.scope, source, refusal.message);
    validateEntry(header);
    if (!retainedRemoval) checkHeaderLinks();
  }
  const mapping = detailKeyMapping(headerTable, table, detail);
  const links = Object.fromEntries(
    mapping.map((pair) => [
      pair.detail,
      current.header.values[headerTable.id + '.' + pair.header] ?? null,
    ]),
  );
  function checkHeaderLinks() {
    for (const pair of mapping)
      if (
        comparableSqlValue(
          boundValue(headerTable, pair.header, header.values[pair.header] ?? null),
        ) !==
        comparableSqlValue(
          boundValue(
            headerTable,
            pair.header,
            current.header.values[headerTable.id + '.' + pair.header] ?? null,
          ),
        )
      )
        fail('明細と対応する見出し項目は一括編集で変更できません。');
  }
  if (!retainedRemoval) checkHeaderLinks();
  const diagnostics: StorageError[] = [];
  let removalRefused = false;
  let finishRemoval: (() => void) | undefined;
  const finishAutomaticCheck = () => finishRemoval?.();
  const normalDiagnostic = (error: StorageError): never => {
    if (isTerminalHostError(error)) throw error;
    retainedRemoval?.assertSameWriter();
    const admitted = finishRemoval !== undefined;
    finishAutomaticCheck();
    if (checkOnly || nativeWrite)
      throw new AggregateAutomaticCheckDiagnostic(error, admitted && !removalRefused);
    throw error;
  };
  const removalRefusals = new Map<string, { scope: RecordValues; message: string }>();
  function validateEntry(entry: PreparedWrite) {
    try {
      rules.assertValid(entry.scope, entry.table);
      if (entry.operation === 'delete') return;
      const auto = pendingGeneratedFields(entry);
      entry.values = { ...entry.values, ...normalized(entry.table, entry.values, auto) };
      validateFieldChoices(db, document, entry.table, entry.values, auto);
      assertRuleChoices(entry.table, rules, entry.scope, entry.values);
      validateReferences(db, document, entry.table, { ...entry.scope, ...entry.values });
    } catch (error) {
      if (!(error instanceof StorageError) || error.status !== 422) throw error;
      diagnostics.push(error);
      if (error.field)
        rules.setFieldError(
          entry.scope,
          error.field.includes('.') ? error.field : entry.table.id + '.' + error.field,
          error.message,
        );
    }
  }
  const existing = new Map(current.rows.map((row) => [keyText(row.key), row]));
  const seen = new Set<string>();
  const prepared: PreparedWrite[] = [];
  let wroteSummary = false;
  // Watch actual BD/AS bodies, not the total_changes() of their rolled-back
  // field binding and collection turns (SQLite still counts those writes).
  const observeSummary = checkOnly
    ? () => {
        const before = aggregateSqlChanges(db);
        return () => {
          if (aggregateSqlChanges(db) !== before) wroteSummary = true;
        };
      }
    : undefined;
  const seenPreviews = new Set<string>();
  if (checkOnly && turn?.beforeRow && input.rows.some((row) => row.operation === 'delete')) {
    // A malformed draft is not a later native gesture. Validate the entire
    // row identity graph before the first removal can checkpoint anything.
    const identities = new Set<string>();
    const previews = new Set<string>();
    for (const row of input.rows) {
      if (row.operation === 'create') {
        if (
          row.key ||
          row.revision ||
          (row.rowId && (previews.has(row.rowId) || !frame.rowPreviews.has(row.rowId)))
        )
          fail('新しい明細の入力状態を読み直してください。');
        if (row.rowId) previews.add(row.rowId);
        continue;
      }
      const identity = keyText(row.key ?? {}),
        original = existing.get(identity);
      if (!original || identities.has(identity) || row.rowId)
        fail('表示された明細を読み直してください。');
      if (row.revision !== original.revision)
        throw new StorageError('明細の版が変更されています。', 409);
      identities.add(identity);
    }
    if (identities.size !== existing.size)
      fail('読み込んだ明細が不足しています。削除する行は削除として指定してください。');
  }
  const removals = input.rows.filter((row) => row.operation === 'delete');
  if (retainedRemoval) {
    // The entire removal intent was verified before approval. Do not bind,
    // count, or key-validate the removed records as part of the live grid.
    for (const row of removals) seen.add(keyText(row.key!));
  } else if (nativeWrite) {
    // Only approval/withdrawal turns own the private queue. A SAVE validates
    // and consumes the requested entries without editing admission state.
    retainedRemovalOrder(frame, removals, (row) => keyText(row.key ?? {}));
  } else {
    // Legacy draft admission withdraws rows restored to the grid.
    const removalKeys = new Set(removals.map((row) => keyText(row.key ?? {})));
    for (const key of frame.removedRows.keys())
      if (!removalKeys.has(key)) frame.removedRows.delete(key);
  }
  for (const submitted of [
    ...(retainedRemoval ? [] : removals),
    ...input.rows.filter((row) => row.operation !== 'delete'),
  ]) {
    if (submitted.operation !== 'delete') yield* prepareHeader();
    const previewInput = submitted.rowId ? frame.rowPreviews.get(submitted.rowId) : undefined;
    const existingIndex =
      submitted.operation === 'create'
        ? -1
        : frame.offer.rows.findIndex((item) => keyText(item.key) === keyText(submitted.key ?? {}));
    assertAggregateBinaryInputs(
      table,
      detail.columns,
      submitted.values,
      submitted.binaryInputs,
      previewInput?.offer ?? (existingIndex >= 0 ? frame.offer.rows[existingIndex] : undefined),
      submitted.operation === 'create',
    );
    const row = {
      ...submitted,
      values: previewInput
        ? aggregateInputEdits(
            table,
            previewInput.offer,
            previewInput.accepted,
            submitted.values,
            currentOffer,
            submitted.binaryInputs,
          )
        : existingIndex >= 0
          ? aggregateInputEdits(
              table,
              frame.offer.rows[existingIndex]!,
              frame.accepted.rows[existingIndex]!,
              submitted.values,
              currentOffer,
              submitted.binaryInputs,
            )
          : submitted.values,
    };
    if (row.operation !== 'create') {
      const identity = keyText(row.key ?? {});
      if (!existing.has(identity)) fail('この見出しに属さない明細は更新・削除できません。');
      if (seen.has(identity)) fail('同じ明細が重複しています。');
      seen.add(identity);
      // A single Web CHECK can carry several native removal gestures. Once
      // one is refused, the subsequent gestures have not been admitted yet.
      if (checkOnly && removalRefused && row.operation === 'delete') continue;
    } else if (row.key || row.revision)
      fail('新しい明細に既存レコードのキー・版は指定できません。');
    if (row.rowId) {
      if (
        row.operation !== 'create' ||
        seenPreviews.has(row.rowId) ||
        !frame.rowPreviews.has(row.rowId)
      )
        fail('新しい明細の入力状態を読み直してください。');
      seenPreviews.add(row.rowId);
    }
    if (row.operation !== 'create') {
      const offeredIndex = frame.offer.rows.findIndex(
        (item) => keyText(item.key) === keyText(row.key ?? {}),
      );
      assertOfferedFields(table, detail.columns, frame.offer.rows[offeredIndex]!, row.values);
      stageAcceptedInput(table, accepted.rows[offeredIndex]!, row.values);
    } else {
      const preview = row.rowId ? frame.rowPreviews.get(row.rowId) : undefined;
      assertNewRowInput(
        table,
        detail.columns,
        row.values,
        links,
        preview?.offer.fieldStates,
        preview?.offer.values,
      );
      if (preview) stageAcceptedInput(table, preview.accepted, row.values);
    }
    const retainedRow =
      row.operation === 'create' ? undefined : existing.get(keyText(row.key ?? {}));
    const preview =
      row.operation === 'create' && row.rowId ? frame.rowPreviews.get(row.rowId) : undefined;
    const scope = retainedRow
      ? {
          ...retainedRow.values,
          ...frame.offer.rows.find((item) => keyText(item.key) === keyText(row.key ?? {}))!.values,
        }
      : preview
        ? { ...preview.scope, ...preview.offer.values }
        : { ...header.scope };
    if (retainedRow) rules.transferScope(retainedRow.values, scope);
    if (preview) {
      if (!preview.initialized) {
        const number = frame.newRowNumber(input.rows, row.rowId);
        Object.assign(row.values, number);
        for (const [id, value] of Object.entries(number)) scope[table.id + '.' + id] = value;
      }
      rules.transferScope(preview.scope, scope);
      frame.initializeRowPreview(row.rowId!, scope);
    }
    Object.assign(
      scope,
      nonlocalValues(document, table, {
        ...header.scope,
        ...Object.fromEntries(
          Object.entries(header.values).map(([id, value]) => [headerTable.id + '.' + id, value]),
        ),
      }),
    );
    if (row.operation === 'create' && !preview)
      row.values = {
        ...row.values,
        ...frame.newRowNumber([
          ...input.rows.filter((item) => item.operation !== 'create'),
          ...prepared
            .filter((item) => item.operation === 'create')
            .map((item) => ({ operation: 'create' as const, values: item.values })),
        ]),
      };
    const removalKey = row.operation === 'delete' ? keyText(row.key ?? {}) : '';
    const signature =
      row.operation === 'delete'
        ? JSON.stringify([row.revision, localValues(table, accepted.rows[existingIndex]!.values)])
        : '';
    const queued = row.operation === 'delete' ? frame.removedRows.get(removalKey) : undefined;
    const reuseRemoval = queued?.signature === signature;
    // Admission of a fresh or changed removal is the separate 11a–11b turn.
    if (nativeWrite && row.operation === 'delete' && !reuseRemoval)
      fail('明細削除には現在の行の承認が必要です。');
    const errorsBeforeRemoval = diagnostics.length;
    const beforeRemoval =
      row.operation === 'delete' && !reuseRemoval ? aggregateSqlChanges(db) : undefined;
    if (beforeRemoval !== undefined) {
      frame.removedRows.delete(removalKey);
      turn?.beforeRow?.();
    }
    // Bracket only the removal row's BD rule bodies. Serialization SQL (field
    // getters during validation and the automatic CHECK summary) never owns
    // the removal checkpoint; wroteSummary keeps its own rule-body brackets.
    let removalRuleWrote = false;
    const observeRemovalRules = () => {
      const end = observeSummary?.();
      const before = aggregateSqlChanges(db);
      return () => {
        if (aggregateSqlChanges(db) !== before) removalRuleWrote = true;
        end?.();
      };
    };
    let entry: PreparedWrite;
    try {
      entry = reuseRemoval
        ? nativeWrite
          ? retainedRemovalEntry(rules, queued.entry)
          : queued.entry
        : yield* prepareWriteSteps(
            db,
            rules,
            { ...ctx, fn: detailFunction(fn, detail) },
            row.operation,
            { ...row, definitionRevision: revision },
            scope,
            links,
            true,
            !!retainedRow || !!preview,
            true,
            row.operation === 'delete' ? observeRemovalRules : undefined,
            onBeforeUpdateFault,
            (checkHeaderFailed || writeReferenceRewound || retainedRemoval) && retainedRow
              ? checkedRows!.get(keyText(retainedRow.key))
              : undefined,
            row.operation !== 'delete' ? onWriteReferenceFault : undefined,
            !!retainedRemoval,
          );
    } catch (error) {
      if (beforeRemoval !== undefined) turn?.afterRow?.(false);
      if (
        !(
          checkOnly &&
          row.operation === 'delete' &&
          error instanceof StorageError &&
          error.status === 422
        )
      )
        throw error;
      diagnostics.push(error);
      removalRefused = true;
      frame.removedRows.delete(removalKey);
      continue;
    }
    if (reuseRemoval) {
      if (row.revision !== retainedRow!.revision)
        throw new StorageError('明細の版が変更されています。', 409);
      validateReferences(db, document, table, { ...entry.scope, ...entry.values });
      guardDelete(db, document, table, entry.values);
    }
    if (row.operation === 'create' && !preview)
      assertNewRowInput(
        table,
        detail.columns,
        Object.fromEntries(
          Object.entries(row.values).filter(([id]) => id !== recordAutoDetailField(table)),
        ),
        links,
        offeredStates(rules, entry.scope),
        undefined,
      );
    prepared.push(entry);
    validateEntry(entry);
    for (const field of headerTable.fields)
      if (Object.hasOwn(entry.scopeWrites, headerTable.id + '.' + field.id))
        header.values[field.id] = entry.scopeWrites[headerTable.id + '.' + field.id]!;
    // Native removeRow gates each current-row removal on detail BD and header BD/AS().
    if (entry.operation === 'delete' && !reuseRemoval) {
      yield* summary(header, 'BD', entry);
      validateEntry(header);
      validateEntry(entry);
      for (const scope of [header.scope, entry.scope])
        for (const [source, state] of Object.entries(offeredStates(rules, scope)))
          if (state.invalid)
            removalRefusals.set(source, {
              scope,
              message: state.error || '入力を確認してください。',
            });
      const admitted = diagnostics.length === errorsBeforeRemoval;
      if (admitted) {
        const complete = () => {
          turn?.afterRow?.(true);
          frame.rememberRemoval(
            removalKey,
            signature,
            entry,
            beforeRemoval!,
            turn,
            removalRuleWrote,
          );
        };
        if (checkOnly && turn?.beforeRow) {
          finishRemoval = complete;
          turn.beforeAutomaticCheck?.();
        } else complete();
      } else {
        turn?.afterRow?.(false);
        removalRefused = true;
        frame.removedRows.delete(removalKey);
      }
    }
  }
  yield* prepareHeader();
  if (seen.size !== existing.size)
    fail('読み込んだ明細が不足しています。削除する行は削除として指定してください。');
  function* summary(
    entry: PreparedWrite,
    event = 'B' + entry.event,
    context: Pick<PreparedWrite, 'table' | 'values' | 'scope' | 'scopeWrites'> = entry,
  ): RuleSteps<void> {
    if (entry.operation === 'delete') return;
    // XF310.removeRow runs header BD/AS with the selected detail still bound.
    // Activate that retained row scope, not a header-only clone: its shared
    // header cells and row/reference cells must keep their oldValue and state.
    const beforeScope = context.scope;
    context.scope = {
      ...context.scope,
      ...nonlocalValues(
        document,
        context.table,
        Object.fromEntries(
          Object.entries(header.values).map(([key, value]) => [headerTable.id + '.' + key, value]),
        ),
      ),
    };
    rules.transferScope(beforeScope, context.scope);
    entry.values = yield [
      entry.table,
      entry.fn,
      entry.values,
      event,
      'AS()',
      entry.before?.values,
      context.scope,
      context.scopeWrites,
      false,
      undefined,
      false,
      observeSummary,
    ];
    // A header script can change or reject detail/reference cells too. Collect
    // them into the same row before validation, retention and its eventual AD.
    if (context !== entry) context.values = localValues(context.table, context.scope);
    if (context !== header)
      for (const field of headerTable.fields)
        if (Object.hasOwn(context.scopeWrites, headerTable.id + '.' + field.id))
          header.values[field.id] = context.scopeWrites[headerTable.id + '.' + field.id]!;
  }
  const finalDetail =
    prepared.filter((entry) => entry.operation !== 'delete').at(-1) ?? prepared.at(-1);
  const headerContext = finalDetail ?? {
    table,
    values: localValues(table, {}),
    scope: aggregateHeaderScope(
      db,
      rules,
      document,
      table,
      header.scope,
      undefined,
      [...headerTable.scripts, ...fn.scripts].some(
        (script) => matchesRuleEvent(script, 'BU', 'AS()') || matchesRuleEvent(script, 'AU', ''),
      ),
    ),
    scopeWrites: {},
  };
  yield* summary(header, 'BU', headerContext);
  validateEntry(header);
  // The source always reaches header BU/AS(), but detail AS only follows a
  // clean header/row validation boundary. All current rows are checked first.
  if (diagnostics.length) normalDiagnostic(diagnostics[0]!);
  for (const entry of prepared) {
    yield* summary(entry);
    validateEntry(entry);
  }
  if (diagnostics.length) normalDiagnostic(diagnostics[0]!);
  try {
    for (const entry of [header, ...prepared])
      assertWriteKeys(entry, entry === header ? {} : links);
    checkHeaderLinks();
  } catch (error) {
    if (retainedRemoval && error instanceof StorageError && error.status === 422)
      normalDiagnostic(error);
    throw error;
  }
  // Compare the original read graph only after withdrawing provisional counters.
  // A changed provisional row is a terminal refusal, not a recoverable 409.
  restoreCheckNumbers?.();
  // The fault's shared rollback may have rewound the offer. The closing
  // CHECK still validates keys, but will neither re-offer nor persist it.
  if (retainedRemoval) retainedRemoval.assertSameWriter();
  else if (!checkHeaderFailed && !writeReferenceRewound) {
    if (
      checkWritesBefore === undefined ||
      aggregateSqlChanges(db) === checkWritesBefore ||
      frame.rebaseCheckOwnerState()
    )
      assertAggregateFresh(db, frame);
  }
  try {
    validateAggregateKeys(db, document, header, prepared, rules);
  } catch (error) {
    if (error instanceof StorageError && error.status === 422) normalDiagnostic(error);
    throw error;
  }
  finishAutomaticCheck();
  if (checkOnly) return { key: current.header.key, updated: true, wroteSummary };
  nativeWrite?.beforePersistence();
  let detailRejected = false;
  const dataVersion = () => db.prepare('PRAGMA main.data_version').get()!.data_version;
  const versionBeforeWrites = rollbackConstraint && dataVersion();
  const remaining = prepared.filter((item) => item.operation !== 'delete');
  const checkpointRows = new Map<PreparedWrite, AppRecord | undefined>();
  if (rollbackConstraint && remaining.some((entry, index) => index > 0 && entry.before)) {
    const path = db.location();
    if (!path) throw new Error('共有取引の確定済み明細を確認できません。');
    // This read-only observer sees just the committed detail image under the
    // writer's lock. Like the independent numbering observer, it must not
    // run journal recovery: the live writer has already mirrored reservations.
    const committed = new DatabaseSync(sqlitePath(path), { readOnly: true, timeout: 5000 });
    try {
      bindSqlNativeFunctions(committed);
      if (credentialSqlRules(db).length) bindCredentialSqlPolicy(committed, document, true);
      for (const later of remaining.slice(1))
        if (later.before)
          checkpointRows.set(
            later,
            persistedAggregateRow(committed, document, table, later.before.key),
          );
    } finally {
      committed.close();
    }
  }
  const savedHeader = yield* persistWriteSteps(
    db,
    rules,
    document,
    header,
    'deferred',
    rollbackConstraint,
    undefined,
    undefined,
    nativeWrite?.onStatementRejected,
  );
  if (!savedHeader) return { key: current.header.key, updated: false, rejectionCode: '99' };
  for (const entry of prepared.filter((item) => item.operation === 'delete'))
    yield* persistWriteSteps(
      db,
      rules,
      document,
      entry,
      nativeWrite ? 'unchecked' : 'checked',
      undefined,
      undefined,
      undefined,
      nativeWrite?.onStatementRejected,
    );
  const rewound = new Map<PreparedWrite, { current: AppRecord | undefined }>();
  for (const [index, entry] of remaining.entries()) {
    yield* persistWriteSteps(
      db,
      rules,
      document,
      entry,
      nativeWrite ? 'unchecked' : 'checked',
      rollbackConstraint &&
        ((error) => {
          detailRejected = true;
          rollbackConstraint(error);
          // The shared rollback reopens the writer transaction. Never accept
          // fresh revisions from a different connection in that interval (or
          // during an earlier AU/child checkpoint).
          if (dataVersion() !== versionBeforeWrites)
            throw terminalHostError(new StorageError('明細が別の処理で変更されました。', 409));
          for (const later of remaining.slice(index + 1)) {
            if (!later.before) continue;
            const current = persistedAggregateRow(db, document, table, later.before.key);
            const checkpoint = checkpointRows.get(later);
            // data_version ignores own COMMITs. Only adopt the exact committed
            // baseline captured before write events, or keep the offered version.
            if (
              current?.revision !== later.before.revision &&
              current?.revision !== checkpoint?.revision
            )
              throw terminalHostError(new StorageError('明細が別の処理で変更されました。', 409));
            rewound.set(later, { current });
          }
        }),
      rewound.get(entry),
      undefined,
      nativeWrite?.onStatementRejected,
    );
  }
  // Row after-events can change shared header cells. Do not reload stale header
  // values over them when activating the final row for header AU.
  const afterContext =
    prepared.filter((entry) => entry.operation !== 'delete').at(-1) ??
    prepared.at(-1) ??
    headerContext;
  header.values = localValues(headerTable, afterContext.scope);
  yield [
    headerTable,
    fn,
    header.values,
    'AU',
    '',
    header.before?.values,
    afterContext.scope,
    undefined,
    !nativeWrite,
  ];
  return detailRejected
    ? { key: savedHeader.key, updated: false, rejectionCode: '20' }
    : { key: savedHeader.key, updated: true };
}
/** Header BD field refusal has a shared Session rollback in XF310:1942–1946,
 * unlike earlier row-removal validation or ordinary recoverable action failures. */
export class AggregateDeleteVeto extends StorageError {
  constructor(error: StorageError) {
    super(error.message, error.status, error.field);
  }
}

/** Native DELETE consumes only the removed-row queue (:1894), not an invented cascade.
 * Remaining/enforced references veto the header. Shared steps keep S09 checkpoints intact. */
function* aggregateDeleteSteps(
  db: DatabaseSync,
  input: AggregateWrite,
  frame: AggregateFrame,
  accepted: AppAggregate,
  nativeWrite?: RetainedAggregateWriteTurn,
): RuleSteps<boolean> {
  const ctx = aggregateContext(db, frame.functionId);
  const { document, revision, fn, table, headerTable, detail } = ctx;
  assertMainWrite(db, document.id, headerTable, fn.type);
  if (input.rows.some((row) => row.operation === 'delete'))
    assertMainWrite(db, document.id, table, fn.type);
  preflightDeleteGraph(db, document, headerTable);
  if (input.rows.some((row) => row.operation === 'delete'))
    preflightDeleteGraph(db, document, table);
  if (input.definitionRevision !== revision || input.revision !== frame.snapshot.revision)
    throw new StorageError('一括編集の版が変更されています。', 409);
  if (
    primaryKey(headerTable).some(
      (id) =>
        boundValue(headerTable, id, input.key[id] ?? null) !==
        boundValue(headerTable, id, frame.snapshot.header.key[id] ?? null),
    )
  )
    fail('表示された見出しを選んでください。');
  const currentOffer =
    input.offerRevision !== undefined && input.offerRevision === frame.offerRevision;
  const headerEdits = aggregateInputEdits(
    headerTable,
    frame.offer.header,
    frame.accepted.header,
    input.header,
    currentOffer,
  );
  const draft = {
    header: headerEdits,
    rows: input.rows.map((row) => {
      if (row.operation === 'create') return row;
      const index = frame.offer.rows.findIndex((item) =>
        primaryKey(table).every(
          (id) =>
            boundValue(table, id, item.key[id] ?? null) ===
            boundValue(table, id, row.key?.[id] ?? null),
        ),
      );
      return index < 0
        ? row
        : {
            ...row,
            values: aggregateInputEdits(
              table,
              frame.offer.rows[index]!,
              frame.accepted.rows[index]!,
              row.values,
              currentOffer,
            ),
          };
    }),
  };
  validateAggregateAdditionDraft(frame, draft);
  stageAcceptedInput(headerTable, accepted.header, headerEdits);
  if (['T', 'true'].includes(headerTable.attributes.NoUpdate ?? ''))
    fail('このテーブルは更新禁止です。');
  const rules = frame.rules;
  const headerScope = aggregateAdditionHeaderScope(frame, headerEdits);
  rules.clearErrors(headerScope);
  const prepared: PreparedWrite[] = [];
  const removalKeyOf = (row: AggregateWrite['rows'][number]) =>
    JSON.stringify(
      primaryKey(table).map((id) =>
        comparableSqlValue(boundValue(table, id, row.key?.[id] ?? null)),
      ),
    );
  const removals = draft.rows.filter((item) => item.operation === 'delete');
  if (nativeWrite) retainedRemovalOrder(frame, removals, removalKeyOf);
  for (const row of removals) {
    const previousIndex = frame.offer.rows.findIndex((item) =>
      primaryKey(table).every(
        (id) =>
          boundValue(table, id, item.key[id] ?? null) ===
          boundValue(table, id, row.key?.[id] ?? null),
      ),
    );
    const previous = frame.offer.rows[previousIndex]!;
    stageAcceptedInput(table, accepted.rows[previousIndex]!, row.values);
    const removalKey = removalKeyOf(row);
    const signature = JSON.stringify([
      row.revision,
      localValues(table, accepted.rows[previousIndex]!.values),
    ]);
    const queued = frame.removedRows.get(removalKey);
    if (queued?.signature === signature) {
      if (row.revision !== frame.snapshot.rows[previousIndex]!.revision)
        throw new StorageError('明細の版が変更されています。', 409);
      const entry = nativeWrite ? retainedRemovalEntry(rules, queued.entry) : queued.entry;
      Object.assign(entry.scope, nonlocalValues(document, table, headerScope));
      validateReferences(db, document, table, { ...entry.scope, ...entry.values });
      guardDelete(db, document, table, entry.values);
      prepared.push(entry);
      continue;
    }
    if (nativeWrite) throw new StorageError('明細削除には現在の行の承認が必要です。', 422);
    const scope = { ...previous.values, ...nonlocalValues(document, table, headerScope) };
    // Offers are serialized clones, not VM owners. Keep the snapshot row's field identity
    // so recovery/refresh publishes these edited values rather than the original read cells.
    rules.transferScope(frame.snapshot.rows[previousIndex]!.values, scope);
    const entry = yield* prepareWriteSteps(
      db,
      rules,
      { ...ctx, fn: detailFunction(fn, detail) },
      'delete',
      { ...row, definitionRevision: revision },
      scope,
      {},
      true,
      true,
      true,
    );
    // Native :2176–2183 adds the header AS error count; a later clearing cannot subtract detail vetoes.
    let detailFailure: StorageError | undefined;
    try {
      rules.assertValid(entry.scope, table);
    } catch (error) {
      if (!(error instanceof StorageError) || error.status !== 422) throw error;
      detailFailure = error;
    }
    // removeRow's selected detail remains bound for header BD/AS, even on refusal.
    yield [
      headerTable,
      fn,
      localValues(headerTable, entry.scope),
      'BD',
      'AS()',
      localValues(headerTable, frame.snapshot.header.values),
      entry.scope,
      entry.scopeWrites,
      false,
    ];
    for (const field of headerTable.fields)
      headerScope[headerTable.id + '.' + field.id] =
        entry.scope[headerTable.id + '.' + field.id] ?? null;
    if (detailFailure) throw detailFailure;
    rules.assertValid(entry.scope, table);
    rules.assertValid(entry.scope, headerTable);
    prepared.push(entry);
  }
  assertAggregateFresh(db, frame);
  // XF310:1906 runs queued detail AD but discards its field-error count.
  nativeWrite?.beforePersistence();
  for (const entry of prepared)
    yield* persistWriteSteps(
      db,
      rules,
      document,
      entry,
      'unchecked',
      undefined,
      undefined,
      undefined,
      nativeWrite?.onStatementRejected,
    );
  const scope =
    prepared.at(-1)?.scope ??
    aggregateHeaderScope(
      db,
      rules,
      document,
      table,
      headerScope,
      rules.aggregateDetailScope(),
      true,
    );
  const values = yield [
    headerTable,
    fn,
    localValues(headerTable, headerScope),
    'BD',
    '',
    localValues(headerTable, frame.snapshot.header.values),
    scope,
    undefined,
    false,
    undefined,
    true,
  ];
  // Keep the final detail bound for the rule, but count errors only from the
  // shared header cells. A detail AD diagnostic is not a header BD veto.
  // Only a field veto (not a getter or script exception) requests shared rollback.
  // XF310:8219–8240: runScript("BD","") counts field errors only after a selected
  // rule ran; with no effective header BD rule (none, or Hold only) it returns 0,
  // so header cells marked earlier (for example by detail AD) cannot veto.
  const headerBd = [...headerTable.scripts, ...fn.scripts].some((script) =>
    matchesRuleEvent(script, 'BD', '', true),
  );
  if (headerBd)
    try {
      rules.assertValid(headerScope, headerTable);
    } catch (error) {
      if (error instanceof FieldValidationError) throw new AggregateDeleteVeto(error);
      throw error;
    }
  validateReferences(db, document, headerTable, { ...scope, ...values });
  try {
    guardDelete(db, document, headerTable, values);
  } catch (error) {
    // A reference refusal follows the confirmed DELETE's detail tail. The
    // retained owner must rewind those changes and reoffer the same screen.
    if (
      nativeWrite &&
      error instanceof StorageError &&
      error.status === 409 &&
      !isTerminalHostError(error)
    )
      throw new AggregateDeleteVeto(error);
    throw error;
  }
  const header: PreparedWrite = {
    table: headerTable,
    fn,
    operation: 'delete',
    event: 'D',
    values,
    before: {
      ...frame.snapshot.header,
      values: localValues(headerTable, frame.snapshot.header.values),
    },
    scope,
    scopeWrites: {},
  };
  assertWriteKeys(header);
  // Confirmed header DELETE checks BD, not isClosing or the AD error count
  // (XF310:1070–1091,1919–1935). AD still runs and can throw before commit.
  let deleted = true;
  yield* persistWriteSteps(
    db,
    rules,
    document,
    header,
    'unchecked',
    undefined,
    undefined,
    undefined,
    nativeWrite &&
      ((error) => {
        deleted = false;
        nativeWrite.onStatementRejected(error);
      }),
  );
  return deleted;
}
function pendingGeneratedFields({ table, operation }: PreparedWrite) {
  if (operation !== 'create') return [];
  const detailNumber = recordAutoDetailField(table);
  return table.fields
    .filter((field) => !field.virtual && (autoNumberId(field) || detailNumber === field.id))
    .map((field) => field.id);
}

/** Private 4a seam after rules have produced a draft, before generated DML. The
 * caller supplies the already prepared header and detail values, not an evaluation
 * callback. A later SAVE still prepares and executes its own current input. */
export function planApplicationAggregateTrial<Command, Result>(
  tx: ApplicationTransactionCoordinator<DatabaseSync, Command, Result>,
  owner: TransactionOwner,
  document: ModelDocument,
  header: PreparedWrite,
  rows: readonly PreparedWrite[],
) {
  if (
    document.id !== tx.session.definitionId ||
    header.fn.type !== 'XF310' ||
    header.operation !== 'update' ||
    !header.before ||
    header.fn.table !== header.table.id ||
    header.fn.details.length !== 1 ||
    rows.some(
      (row) =>
        row.fn.id !== header.fn.id ||
        row.fn.type !== 'XF310' ||
        row.table.id !== header.fn.details[0]!.table ||
        (row.operation === 'create') === !!row.before,
    )
  )
    throw new Error('Invalid aggregate trial context.');
  // Clone once, keeping the plan private to this handle. Fresh checks never
  // change the plan or feed disposable values back into live rule scopes.
  const plan = structuredClone({ document, entries: [header, ...rows] });
  return bindTransactionTrial(
    tx,
    owner,
    (db) => {
      const current = plan.entries.map((entry) => {
        const { before, table, operation } = entry;
        assertMainWrite(db, plan.document.id, table, entry.fn.type);
        if (
          before &&
          persistedAggregateRow(db, plan.document, table, before.key)?.revision !== before.revision
        )
          throw new StorageError('明細または見出しの版が変更されています。', 409);
        assertWriteKeys(entry);
        const auto = pendingGeneratedFields(entry);
        const values =
          operation === 'delete'
            ? entry.values
            : { ...entry.values, ...normalized(table, entry.values, auto) };
        if (operation !== 'delete') validateFieldChoices(db, plan.document, table, values, auto);
        validateReferences(db, plan.document, table, { ...entry.scope, ...values });
        if (operation === 'delete') guardDelete(db, plan.document, table, values);
        return { ...entry, values };
      });
      validateAggregateKeys(db, plan.document, current[0]!, current.slice(1));
      return current;
    },
    (scratch, [header, ...rows]) => {
      for (const entry of [
        header!,
        ...rows.filter((row) => row.operation === 'delete'),
        ...rows.filter((row) => row.operation !== 'delete'),
      ]) {
        const { table } = entry;
        let { values } = entry;
        if (entry.operation === 'create') {
          values = {
            ...values,
            ...generatedInsertValues(scratch, plan.document, table, entry.fn.type, values),
          };
          values = { ...values, ...normalized(table, values) };
        }
        const target = generatedWriteTarget(scratch, plan.document, table);
        try {
          dispatchGeneratedWrite(
            scratch,
            plan.document,
            entry,
            values,
            table.fields.filter((field) => !field.virtual),
            target,
          );
        } catch (error) {
          if (isGeneratedConstraint(error) && !isTerminalHostError(error))
            throw new AggregateStorageWriteError(error);
          throw error;
        }
      }
    },
  );
}

function validateAggregateKeys(
  db: DatabaseSync,
  document: ModelDocument,
  header: PreparedWrite,
  rows: readonly PreparedWrite[],
  rules?: RuleExecution,
) {
  try {
    validateUniqueKeys(db, document, header.table, header.values, header.before?.values);
  } catch (error) {
    if (error instanceof StorageError && error.field)
      rules?.setFieldError(header.scope, header.table.id + '.' + error.field, error.message);
    throw error;
  }
  if (!rows.length) return;
  const table = rows[0]!.table;
  const current = rows.filter((entry) => entry.operation !== 'delete');
  const exclusions = rows.flatMap((entry) =>
    entry.before ? [keyCondition(table, entry.before.key)] : [],
  );
  for (const key of table.keys.filter((key) => ['PK', 'SK'].includes(key.type))) {
    const seen = new Set<string>();
    for (const entry of current) {
      if (
        key.fields.some(
          (id) =>
            entry.values[id] == null ||
            (entry.operation === 'create' &&
              !!autoNumberId(table.fields.find((field) => field.id === id)!)),
        )
      )
        continue;
      const params = key.fields.map((id) => boundNativeValue(table, id, entry.values[id]!));
      const identity = JSON.stringify(params, (_, value) =>
        typeof value === 'bigint' ? value.toString() : value,
      );
      const duplicateKey = () => {
        for (const id of key.fields)
          rules?.setFieldError(entry.scope, table.id + '.' + id, 'キーが重複しています。');
        fail('キーが重複しています。', key.fields[0]);
      };
      if (seen.has(identity)) duplicateKey();
      seen.add(identity);
      const duplicate = db
        .prepare(
          'SELECT 1 FROM ' +
            quote(physicalTable(db, document.id, table.id)) +
            ' WHERE ' +
            key.fields.map((id) => quote(id) + ' = ?').join(' AND ') +
            (exclusions.length
              ? ' AND NOT (' +
                exclusions.map((condition) => '(' + condition.sql + ')').join(' OR ') +
                ')'
              : ''),
        )
        .get(...params, ...exclusions.flatMap((condition) => condition.params));
      if (duplicate) duplicateKey();
    }
  }
}

export function referenceOptions(
  db: DatabaseSync,
  functionId: string,
  referenceId: string,
  search: string,
  offset: number,
) {
  const { document, table } = context(db, functionId);
  const reference = table.references.find((item) => item.id === referenceId);
  const target = document.tables.find((item) => item.id === reference?.target);
  if (!target || !reference) throw new StorageError('参照定義がありません。', 404);
  const requested = new Set([
    ...referenceFetchedFields(document, table, reference),
    ...primaryKey(target),
  ]);
  assertRuntimeReadFields(db, document, target, requested);
  const readTarget = { ...target, fields: runtimeTableFields(db, document, target) };
  const fields = readTarget.fields.filter((field) => !field.virtual);
  const where = search
    ? ' WHERE ' +
      fields
        .map((field) => 'instr(lower(CAST(' + quote(field.id) + ' AS TEXT)), lower(?)) > 0')
        .join(' OR ')
    : '';
  const params = search ? fields.map(() => search) : [];
  const physical = referenceTable(db, document, target);
  const statement = db.prepare(
    'SELECT ' +
      runtimeReadProjection(db, document, target, requested) +
      ' FROM ' +
      physical +
      where +
      ' ORDER BY ' +
      primaryKey(target).map(quote).join(', ') +
      ' LIMIT 50 OFFSET ?',
  );
  statement.setReadBigInts(true);
  return {
    table: readTarget,
    reference,
    total: Number(db.prepare('SELECT COUNT(*) AS n FROM ' + physical + where).get(...params)!.n),
    records: statement.all(...params, offset).map((row) => record(db, document, readTarget, row)),
    offset,
  };
}
