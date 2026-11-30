import {
  executionActivityScope,
  progressControl,
  recordActivityLine,
  yieldActivityProgress,
} from './execution-activity';
import {
  assembleScript,
  retainedOwnerProgram,
  scriptFunctionsText,
} from './application-script-source';
import { compatibleScript } from './application-script-syntax';
import {
  getQuickJS,
  newAsyncContext,
  type QuickJSContext,
  type QuickJSAsyncContext,
  type QuickJSHandle,
} from 'quickjs-emscripten';
import { matchesRuleEvent } from './application-rule-events';
import { runtimeTableFields, runtimeDeniedFieldBindings } from './application-reference-table';
import { recordListCandidates } from './application-record-controls';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import {
  sourceField,
  driverPromptTrim,
  nativeBinaryType,
  nativeXf200FieldSources,
  batchColumnEditable,
  batchFields,
  batchFieldEditable,
  primaryKey,
  functionKeyFields,
  autoNumberId,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
  type ModelScript,
  type ScriptParameters,
  type AppRecord,
  type AppFieldState,
  type ModelField,
  type RecordDialog,
} from '@xtea/model';
import {
  FieldValidationError,
  OwnerTurnInvariantError,
  StorageError,
  TimerPreviewBoundaryError,
  isTerminalHostError,
  retireBorrowedWait,
  terminalHostError,
  webLimitRefusal,
} from './errors';
import { SCRIPT_STEP_BUDGET_MS } from './script-budget';
import { regulatedSessionMethods } from './host-access';
import { fileOperatorMethods, scriptFileOperators } from './application-file-operators';
import {
  OwnerCloseBridge,
  OwnerClose,
  type OwnerCloseReceivers,
  type OwnerCloseSignal,
} from './application-owner-close';
import {
  runtimeApplication,
  runtimeSession,
  sessionApi,
  admittedSessionRequest,
  writeBorrowedSystemVariant,
  type SessionNumberOperations,
} from './application-session';
import { sessionSystemMethods } from './application-session-system';
import { sessionMetadataMethods, sessionTableMethods } from './application-session-metadata';
import { authorizeConnection, withGeneratedReadAuthorization } from './connection-authorization';
import type { TransactionOwner } from './application-transaction-coordinator';
import { validateReturnMap } from './application-argument-contracts';
import {
  installIndependentOperators,
  installWorkspaceSqlReplay,
  isIndependentOperatorNativeException,
  type IndependentOperators,
} from './application-independent-operators';
import type { WorkspaceCommitReceipt, WorkspaceMergeConflict } from './application-workspace-port';
import { formatStatementDiagnostic } from './application-statement-diagnostics';
import { wire } from './application-record-values';
import {
  bindOperatorStatementLog,
  bindOperatorStatementTurn,
  classifyTableOperatorConstruction,
  dispatchTableOperator,
  executeTableOperator,
  operatorStatementTurn,
  privateOperatorStatementPolicy,
  type OperatorRequest,
  type OperatorStatementTurn,
  type TableOperatorConstruction,
  type TableOperatorConstructionRequest,
} from './application-table-operator';
import { operatorInputLimit } from './application-operator-input';
import { executeWorkspaceOperator, IndependentNativeException } from './sqlite-workspace-image';
import {
  callGuestAsync,
  guestIntrinsics,
  publishScriptGlobals,
  scriptHostEnvironment,
  type InitialReturnEdits,
} from './application-script-environment';
import {
  TableEvaluators,
  type EvaluatorProgramRequest,
  type EvaluatorRequest,
} from './application-table-evaluator';
import { ownerEvaluatorBoundary } from './application-evaluator-environment';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { scriptDialogEnvironment } from './application-script-dialogs';
import {
  assertTransactionCheckpointAllowed,
  beginCheckpointProhibition,
  isTransactionCheckpointProhibited,
  isProvisionalRowAdmission,
} from './application-transaction-preview';
import {
  readCallWireParameters,
  type MapTransfer,
  type MapTransferRoots,
} from './application-map-transfer';
import { installSqlReplay } from './application-sql-replay';
import {
  isOfferProjection,
  primitiveGuestString,
  projectOffer,
  readGuestError,
  RegisteredOfferProjection,
} from './application-offer-projection';

/** Distinguishes VM exceptions from actionable data/field validation failures. */
export class RuleScriptError extends StorageError {
  resumedRule = false;
  reportHelperReturns: readonly (string | undefined)[] = [];
}
/** Authored code can catch the denial, but cannot manufacture its host diagnostic. */
export class RuleFieldReadRefusal extends RuleScriptError {}

export function adapterTransferError(vm: QuickJSContext, error: QuickJSHandle) {
  // Do not inspect properties or stringify a guest value at a failed boundary.
  const detail = vm.typeof(error) === 'string' ? ': ' + vm.getString(error) : '';
  return new Error('Script adapter transfer refused' + detail);
}

// A guest accessor may throw while host code is collecting an offer. That is
// not the original driver's catch around evaluation of a write rule body.
const hostSerializationTurn = Symbol('host serialization turn');
const ruleBodyTurn = Symbol('rule body turn');
type HostSerializationTurn = typeof hostSerializationTurn;
type ContextWithoutGuestExecution = Omit<QuickJSContext, 'evalCode' | 'callFunction' | 'dump'>;

const ruleBodyErrors = new WeakSet<RuleScriptError>();
const syncReadProjectionErrors = new WeakSet<RuleScriptError>();
export function isRuleBodyError(error: unknown): error is RuleScriptError {
  return error instanceof RuleScriptError && ruleBodyErrors.has(error);
}
function markRuleBodyError(error: unknown): never {
  if (error instanceof RuleScriptError) ruleBodyErrors.add(error);
  throw error;
}
export function isOrdinaryScriptFault(error: unknown): error is RuleScriptError {
  return isRuleBodyError(error) && !isTerminalHostError(error);
}

/** Resource exhaustion/interruption invalidates the VM, not the submitted data. */
export class RuleVMError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    terminalHostError(this);
  }
}

export type RuleControl = (input: { action: string; args: unknown[] }) => Promise<unknown>;
export type LoginScriptStatus = 'ACT' | 'END' | 'ERR';

const quickJS = await getQuickJS();
/** Shared by initial close preparation and callback-free terminal finalization.
 * XF310:1074–1075 compares native text: Double99 is99.0, not String/Long99. */
const retainsDeleteCode = `(code,longText)=> {
  if(code==null || (typeof code==='number' && !Number.isFinite(code)) || (longText===undefined && !__arrayIncludes(['string','number','boolean'],typeof code)))
    throw Error('RETURN_CODE must be a non-null scalar (key missing, null or invalid).');
  return code==='99' || (longText!==undefined && BigInt(longText)===99n);
}`;
type FieldState = {
  ruleAssigned?: boolean;
  replyValue?: string | number | boolean | null;
  columnOrigin?: 'read' | 'set' | 'initialize';
  value: string | number | boolean | null;
  oldValue: string | number | boolean | null;
  error: string;
  invalid: boolean;
  warning: string;
  editable: boolean;
  enabled: boolean;
  visible?: boolean;
  color: string;
  valueList: string[] | null;
  valueListBackingText: string | null;
  recordListCandidates?: { label: string; key: RecordValues }[] | null;
  promptCode?: string | null;
};

export type InsertKeySelector = {
  kind: 'choice' | 'checkbox' | 'fyear' | 'mseq' | 'ymonth';
  items: { value: string | null; code: string }[];
};

type BindingEntry = {
  definition: ModelField;
  value: unknown;
  previous: unknown;
  read?: boolean;
  [key: string]: unknown;
};

/** An ordinary failure in the generated list traversal, not a constructor refusal. */
export class ListReferReadError extends Error {}

/** The private main-list graph supplies access to the current borrowed view.
 * No DatabaseSync or SQL statement is retained by the rule VM across a turn. */
type BorrowedRuleBinding = Readonly<{
  withView: <T>(read: (view: DatabaseSync) => T) => T;
  classify: (
    view: DatabaseSync,
    request: TableOperatorConstructionRequest,
  ) => TableOperatorConstruction;
  sessionNumbers?: SessionNumberOperations;
}>;
export type BorrowedInvocationBinding = BorrowedRuleBinding &
  Readonly<{
    takeDispatchError: () => Error | undefined;
    sublist?: true;
    withGeneratedReadView?: BorrowedRuleBinding['withView'];
    notice?: (text: string) => void;
    independent?: ReturnType<IndependentOperators>;
    execute?: (input: OperatorRequest) => ReturnType<typeof dispatchTableOperator>;
  }>;
type SyncReadBinding = BorrowedRuleBinding &
  Readonly<{
    control: (input: { action: string; args: unknown[] }) => unknown;
    suspendRecordCommit?: true;
    directRecordStatements?: OperatorStatementTurn;
    notice?: (text: string) => void;
    execute: (input: OperatorRequest) => ReturnType<typeof dispatchTableOperator>;
    reserveEvaluatorNumbers?: (tableId: string) => RecordValues;
    aggregateEvaluatorStatements?: OperatorStatementTurn;
  }>;

// The real synchronous owner has no dialog/child driver. Empty cancellation is
// synchronous and writes the current registered Map, not a guest put override.
const syncReadEnvironment = `
      instance.getReferOperator=()=>__transportRefusal('getReferOperator requires an active list receiver.');
      instance.cancelWithMessage=function(message) {
        const code=__xteaControl('cancel',String(message));
        if(code!==null) __putHostMapKey(__borrowedMaps().returnMap,'RETURN_CODE',code);
      };`;

type ListReferRow = Record<string, SQLOutputValue>;
type ListReferWireRow = Record<
  string,
  | string
  | null
  | {
      $xteaDecimal?: string;
      $xteaNativeClob?: string;
      $xteaNativeBytes?: string;
      kind?: string;
    }
>;
type ListReferEntry = {
  slot: number;
  binding: Extract<TableOperatorConstruction, { outcome: 'constructed' }>;
  lent: boolean;
  found: boolean;
  bytes: number;
  rows?: ListReferWireRow[];
  /** Keep the physical values when the authorized generated query read them. */
  physicalFirst?: ListReferRow;
};

// These methods only access the retained guest's Session metadata, not the DB or host.
const restrictedLoginSessionMethods = new Set([
  'getStatus',
  'getAttribute',
  'setAttribute',
  'setUserAttribute',
  'getFunctionName',
  'getSessionID',
  'getUserID',
  'getUserName',
  'getUserAttribute',
  'getUserEmployeeNo',
  'getUserEmailAddress',
]);

// Shared API implementations, including the separately policy-bound host lane.
export const borrowedRuleSessionMethods = [
  ...sessionSystemMethods,
  ...sessionMetadataMethods,
  ...sessionTableMethods,
  'parseStringToGetXmlDocument',
  'decodeBase64StringToByteArray',
  'getAttribute',
  'setAttribute',
  'setUserAttribute',
  'getSessionID',
  'getFunctionName',
  'getNextNumber',
  'setNextNumber',
  ...regulatedSessionMethods,
  'getUserID',
  'getUserName',
  'getUserAttribute',
  'getUserEmployeeNo',
  'getUserEmailAddress',
  'existsFile',
  'copyFile',
  'renameFile',
  'deleteFile',
  ...fileOperatorMethods,
  'getFilterValue',
  'getFilterValueMap',
  'setFilterValue',
  'getUserVariantDescription',
  'getSystemVariantString',
  'getSystemVariantInteger',
  'getSystemVariantFloat',
  'setSystemVariant',
  'getTaxAmount',
  'getAnnualExchangeRate',
  'getMonthlyExchangeRate',
  'getToday',
  'getTodayTime',
  'formatDate',
  'getThisMonth',
  'getTimeStamp',
  'getOffsetDate',
  'getOffsetTime',
  'getOffsetDateTime',
  'isOffDate',
  'getDaysBetweenDates',
  'getOffsetYearMonth',
  'getMonthsBetweenYearMonths',
  'getLastDateOfTheYearMonth',
  'isValidDate',
  'isValidDateFormat',
  'isValidTime',
  'formatTime',
  'getMinutesBetweenTimes',
  'getFYearOfDate',
  'getMSeqOfDate',
  'getYearMonthOfFYearMSeq',
  'getErrorOfAccountDate',
];
const rawReferKey = (sql: string) => 'native:' + sql;

// Reuse the registered operator transport and strict Map wire. List callFunction
// only adopts the child Map (XF100:870 / XF110:802), without XF000 routing/latch.
const borrowedInvocationCall = `
      instance.callFunction=function(id) {
        const {parameters,parameterId,returned,functionId}=__adapterWire(()=>{
          if(this!==instance) __transportRefusal('Incorrect list call receiver');
          const functionId=String(id), {parmMap:parameters,returnMap:returned}=__borrowedMaps(true);
          return {parameters,parameterId:__wireWeakGet(__objectIds,parameters),returned,functionId};
        });
        const child=__callControl('call',functionId,parameters,returned);
        if(child===null) { __borrowedRequest({action:'dispatchCatch'}); return; }
        __adapterWire(()=>{
          __restoreGraph(child.graph);
          if(child.graph.parametersMapId===(parameterId??__wireWeakGet(__objectIds,parameters)))
            __restoreMapObject(child.parameters,child.graph,'parameters');
          __wireDefine(instance,'returnMap',{__proto__:null,value:__restoreMapObject(child.returnMap,child.graph,'returned')});
        });
      };`;
const borrowedListRefer = `
      let __listReferObjects=new Map();
      const __newReferMap=Map, __referTickets=new WeakMap();
      const __clearListReferObjects=()=>{__listReferObjects=new __newReferMap();};
      const __setReferSlot=(operator,key,value)=>__wireDefine(operator,key,{__proto__:null,value});
      const __syncReferCursor=(slot,index,rows,found)=>{
        const operator=__mapGet(__listReferObjects,slot);
        if(!operator) return;
        if(rows!==null) __setReferSlot(operator,'rows',__operatorRows(rows));
        __setReferSlot(operator,'index',index);
        __setReferSlot(operator,'found',found);
      };
      const __listBaseExecute=__method(TableOperator.prototype.execute);
      const __listBaseNext=__method(TableOperator.prototype.next);
      const __liveRefer=operator=>{
        const ticket=__weakMapGet(__referTickets,operator);
        return ticket && __mapGet(__listReferObjects,ticket.slot)===operator ? ticket : null;
      };
      class __ListReferOperator extends TableOperator {
        execute() {
          const ticket=__liveRefer(this);
          if(!ticket) return __listBaseExecute(this);
          if(this.sqlText!==ticket.text) __transportRefusal('Replacement of a cached reference SQL is not supported');
          const rows=__borrowedRequest({action:'referExecute',...ticket});
          if(!__wireIsArray(rows)) return rows;
          __setReferSlot(this,'rows',__adapterWire(()=>__operatorRows(rows)));
          __setReferSlot(this,'index',-1);
          return rows.length;
        }
        next() {
          const found=__listBaseNext(this), ticket=__liveRefer(this);
          if(found && ticket) __borrowedRequest({action:'referFound',...ticket});
          return found;
        }
      }
      instance.getReferOperator=function(sql) {
        if(this!==instance) __transportRefusal('Incorrect list refer receiver');
        const text=String(sql);
        const found=__borrowedRequest({action:'refer',text});
        let operator=null;
        if(found.slot!==undefined) {
          operator=__mapGet(__listReferObjects,found.slot);
          if(found.binding) {
            operator=new __ListReferOperator(__operatorToken,{...found.binding,form:{kind:'sql',text}});
            __weakMapSet(__referTickets,operator,{slot:found.slot,text});
            __mapSet(__listReferObjects,found.slot,operator);
            if(found.rows) __syncReferCursor(found.slot,-1,found.rows,found.found);
          } else {
            if(found.noRelation) throw Error('getReferOperator: no cached relation to reset');
            __syncReferCursor(found.slot,-1,null,found.found);
          }
        }
        // The scan calls getSqlText even on an earlier null. This is a new
        // ordinary exception, not another attempt to construct an operator.
        if(found.scanFailed) throw Error('getReferOperator: null cached operator');
        return operator;
      };`;

/** One VM per operation. Record scopes retain field state while sharing the instance. */
export class RuleExecution {
  private vm?: QuickJSContext;
  private evaluators?: TableEvaluators;
  private hasOwnerEvaluator = false;
  private deadline = 0;
  private operations = 0;
  private vmFailure?: string;
  private terminalHostFailure?: Error;
  private retired = false;
  private readonly statementTurn;

  private rememberHostFailure(error: unknown) {
    if (error === retireBorrowedWait) this.retired = true;
    else if (isTerminalHostError(error)) {
      this.terminalHostFailure ??= error;
      this.registeredProjection?.poison(this.terminalHostFailure);
    }
  }
  private pendingHostControls = 0;
  private synchronousTurns = 0;
  private serializationTurns = 0;
  private ruleBodyTurns = 0;
  private readonly ownerClose?: OwnerCloseReceivers;
  private ownerCloseBridge?: OwnerCloseBridge;
  private readonly borrowedList?: BorrowedInvocationBinding;
  private get borrowedRules() {
    return this.borrowedList ?? this.syncRead ?? this.borrowedHeader;
  }
  get ownedSyncRead() {
    return this.syncRead !== undefined;
  }
  private listRefers = new Map<string, ListReferEntry>();
  private scriptedReferenceListControls: RecordDialog['controls'] = {};
  private scriptedReferenceListStaticEditable: Record<string, boolean> = {};
  private scriptedReferenceListVisible = false;
  private activeScriptScope?: RecordValues;
  private nextListReferSlot = 0;
  private listReferHasNull = false;
  private listReferBytes = 0;

  get borrowedMainList() {
    return this.borrowedList !== undefined;
  }

  setScriptedReferenceListContext(
    controls: RecordDialog['controls'],
    visible: boolean,
    staticEditable: Record<string, boolean> = {},
  ) {
    this.scriptedReferenceListControls = controls;
    this.scriptedReferenceListStaticEditable = staticEditable;
    this.scriptedReferenceListVisible = visible;
  }

  listReadView<T>(legacy: DatabaseSync | undefined, read: (db: DatabaseSync) => T): T {
    const fixed = this.syncRead ?? this.borrowedHeader;
    if (fixed && legacy === this.db && !this.closed && !this.terminalHostFailure)
      return (this.borrowedHeader?.withGeneratedReadView ?? fixed.withView)(read);
    if (legacy && !this.borrowedRules) return read(legacy);
    if (
      this.borrowedList &&
      (!legacy || (this.borrowedList.sublist && legacy === this.db)) &&
      !this.closed &&
      !this.terminalHostFailure
    )
      return (this.borrowedList.withGeneratedReadView ?? this.borrowedList.withView)(read);
    throw (
      this.terminalHostFailure ??
      terminalHostError(new Error('Mixed or retired list read binding.'))
    );
  }

  /** Only host portions reuse the proof. Rule bodies run outside the scope;
   * RegisteredOfferProjection invalidates it before synchronous guest entry. */
  generatedReadPhase<T>(work: () => T): T {
    return this.borrowedList?.withGeneratedReadView || this.borrowedHeader?.withGeneratedReadView
      ? withGeneratedReadAuthorization(work)
      : work();
  }

  resetListReferOperators() {
    if (!this.borrowedList) throw new Error('Missing borrowed list binding.');
    this.listRefers.clear();
    this.listReferHasNull = false;
    this.listReferBytes = 0;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize('__clearListReferObjects()').dispose();
  }

  private chargeListRefer(bytes: number) {
    this.listReferBytes += bytes;
    if (this.listReferBytes > 32 * 1024 * 1024)
      throw webLimitRefusal('一覧の参照結果の保持上限（32 MiB）を超えました。');
  }

  private listConstruct(request: TableOperatorConstructionRequest) {
    const binding = this.borrowedRules!;
    const result = binding.withView((view) => binding.classify(view, request));
    if (result.outcome === 'refusal') throw result.error;
    if (result.outcome === 'constructor-failure') {
      const signal = { origin: 'operator-constructor', diagnostic: result.diagnostic } as const;
      // XF110 SubList delegates both factories to its main. Temporarily select
      // that specific host receiver, never the guest setter on the SubList.
      if (this.batchEditing) {
        this.#syncMainSignal = true;
        try {
          this.signalOwnerClose(this.ownerClose!.main!, signal);
        } finally {
          this.#syncMainSignal = false;
        }
      } else this.signalOwnerClose(this.ownerClose!.main!, signal);
      return null;
    }
    return result;
  }

  private createListRefer(key: string, form: TableOperatorConstructionRequest['form']) {
    const binding = this.listConstruct({ receiver: 'owner', form });
    if (!binding) {
      this.listReferHasNull = true; // Java appends null to the same cache scan.
      return undefined;
    }
    this.chargeListRefer(128 + 2 * key.length);
    const entry: ListReferEntry = {
      slot: ++this.nextListReferSlot,
      binding,
      lent: false,
      found: false,
      bytes: 0,
    };
    this.listRefers.set(key, entry);
    return entry;
  }

  private saveListReferRows(
    entry: ListReferEntry,
    rows: ListReferWireRow[],
    physicalFirst?: ListReferRow,
  ) {
    let bytes = rows.reduce(
      (bytes, row) =>
        bytes +
        128 +
        Object.entries(row).reduce(
          (charge, [field, value]) =>
            charge +
            2 * field.length +
            (typeof value === 'string'
              ? 2 * value.length
              : value === null
                ? 8
                : 128 +
                  2 *
                    (value.$xteaDecimal ?? value.$xteaNativeClob ?? value.$xteaNativeBytes ?? '')
                      .length),
          0,
        ),
      0,
    );
    // A generated relation also retains its first physical row (including NULL/bytes).
    if (physicalFirst)
      bytes += Object.entries(physicalFirst).reduce(
        (bytes, [field, value]) =>
          bytes +
          2 * field.length +
          (typeof value === 'string'
            ? 2 * value.length
            : value instanceof Uint8Array
              ? value.byteLength
              : 8),
        128,
      );
    this.chargeListRefer(bytes - entry.bytes);
    entry.bytes = bytes;
    entry.rows = rows;
    entry.physicalFirst = physicalFirst;
  }

  private syncListRefer(entry: ListReferEntry, index: number, reload = false) {
    if (!entry.lent) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    try {
      this
        .trustedExpression`__syncReferCursor(${entry.slot},${index},__nativeParse(${reload ? JSON.stringify(entry.rows!) : 'null'}),${entry.found})`.dispose();
    } catch (error) {
      throw terminalHostError(error);
    }
  }

  /** Both call sites index the same native SQL when the bound query proves it.
   * The exact text is an identity only: generated misses/retries stay on the
   * authorized bound plan and never interpret display text as SQL. */
  listReferRow(
    key: string,
    nativeSql: string | undefined,
    table: ModelTable,
    read: () => ListReferRow[],
  ): ListReferRow | undefined {
    if (!this.borrowedList) throw new Error('Missing borrowed list binding.');
    if (nativeSql !== undefined) operatorInputLimit('SQL', nativeSql.length);
    const identity = nativeSql === undefined ? 'bound:' + key : rawReferKey(nativeSql);
    let entry = this.listRefers.get(identity);
    if (entry) {
      if (!entry.rows)
        throw new ListReferReadError('getReferOperator: no cached relation to reset');
      this.syncListRefer(entry, -1);
    }
    if (this.listReferHasNull)
      throw new ListReferReadError('getReferOperator: null cached operator');
    entry ??= this.createListRefer(
      identity,
      nativeSql === undefined
        ? { kind: 'named', operation: 'Select', tableId: table.id }
        : { kind: 'sql', text: nativeSql },
    );
    if (!entry) throw new ListReferReadError('Reference TableOperator is null at next().');
    const reload = !entry.found || !entry.rows;
    if (reload) {
      const physical = read();
      this.saveListReferRows(
        entry,
        physical.map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([id, value]) => {
              const text = wire(value),
                type = table.fields.find((field) => field.id === id)?.type ?? '';
              return [
                id,
                text === null
                  ? ''
                  : type === 'DECIMAL' || type === 'NUMERIC'
                    ? { $xteaDecimal: driverPromptTrim(text) }
                    : type === 'CLOB'
                      ? { $xteaNativeClob: text }
                      : nativeBinaryType(type)
                        ? { $xteaNativeBytes: text, kind: type === 'BLOB' ? 'blob' : 'bytes' }
                        : driverPromptTrim(text),
              ];
            }),
          ),
        ),
        physical[0],
      );
    }
    const first = entry.rows![0];
    if (first) entry.found = true;
    this.syncListRefer(entry, 0, reload);
    // A guest-loaded operator already has native getValueOf carriers. Java's
    // getValueOf trims strings and exposes SQL NULL to the caller as empty.
    return (
      entry.physicalFirst ??
      (first &&
        Object.fromEntries(
          Object.entries(first).map(([id, value]) => [
            id,
            typeof value === 'object' && value !== null
              ? (value.$xteaDecimal ?? value.$xteaNativeClob ?? value.$xteaNativeBytes ?? null)
              : value,
          ]),
        ))
    );
  }
  projectOffer<T>(work: () => T): T {
    if (!this.registeredProjection)
      return this.aggregateOwner ? projectOffer(this.db!, work) : work();
    try {
      this.registeredProjection.assertReceiver(
        this.batchEditing ? this.ownerClose?.sublist : this.ownerClose?.main,
      );
      return this.registeredProjection.run(work);
    } catch (error) {
      this.rememberHostFailure(error);
      throw error;
    }
  }

  private get aggregateOwner() {
    return this.document.functions.some((fn) => fn.id === this.functionId && fn.type === 'XF310');
  }
  private trustedParser?: QuickJSHandle;
  private dynamicScripts = new Map<string, string>();
  private dynamicTab: string | null = null;
  private ownerCommand?: QuickJSHandle;
  private trustedErrorReader?: QuickJSHandle;
  private deniedFieldReader?: QuickJSHandle;
  private scopedFieldDenials = new Set<string>();
  get hasActiveEvaluatorWrite() {
    return Boolean(this.evaluators?.inOperation);
  }
  #ruleResumeCount = 0;
  readonly #reportHelperReturns: (string | undefined)[] = [];
  noteRetainedRuleResume() {
    this.#ruleResumeCount++;
  }
  noteReportHelperReturn(outputId?: string) {
    this.#reportHelperReturns.push(outputId);
  }
  private trustedExpressions = new Map<TemplateStringsArray, QuickJSHandle>();
  private listBindingTemplates = new Map<string, QuickJSHandle>();
  private listBindingMetadata = new Map<string, string>();

  private countApi() {
    if (++this.operations > 1000) {
      this.vmFailure ??= '一連のルールのAPI呼出回数が上限を超えました。';
      throw new RuleVMError(this.vmFailure);
    }
  }
  private ids = new WeakMap<RecordValues, number>();
  private nativeColumnSnapshots = new WeakMap<RecordValues, MapTransferRoots>();
  /** Completed read rows still support host state lookups without rooting guest
   * ScriptFields. Transfer aliases share a slot; rebinding revives live lookup. */
  private retiredListReads = new WeakMap<
    RecordValues,
    {
      snapshot?: {
        states: string | (() => Record<string, FieldState>);
        displayValues: RecordValues;
      };
    }
  >();
  private nextId = 0;
  /** Physical row ownership survives header AS execution in a detail scope. */
  private scopeTables = new Map<number, ModelTable>();
  private headerScope?: RecordValues;
  private activeDetailScope?: RecordValues;
  private aggregateDetailReadInitialization?: RecordValues;
  private aggregateCandidateScopes = new Set<number>();
  /** Query rows are not members of the XF310 grid, even if they use its detail table.
   * Mark before BR/read-scope reuse; ownership follows the VM ID through transfers. */
  setAggregateCandidateScope(scope: RecordValues) {
    this.aggregateCandidateScopes.add(this.id(scope));
  }
  /** XF310 header DELETE does not reset detail fields when its removal queue is empty. */
  aggregateDetailScope() {
    return this.activeDetailScope;
  }
  beginAggregateRead() {
    this.activeDetailScope = undefined;
  }
  /** Private XF310 load: initialize the next BR on the same detail column objects. */
  initializeNextAggregateDetailRead(scope: RecordValues) {
    this.aggregateDetailReadInitialization = scope;
  }
  private retainedReadScopes?: Map<string, number>;
  private batchReadScopes = new Map<string, number>();
  private readonly borrowedBatchReadScopes = new WeakSet<RecordValues>();
  private sharedLoaded = false;
  /** A manually run rule may have installed observable guest getters/prototypes,
   * even when the applied function itself contains no rules. */
  private scriptObserved = false;
  private reportDetailScopes = new WeakSet<RecordValues>();
  private reportDetailKeys = new WeakMap<RecordValues, string[]>();
  private reportDetailSources = new WeakMap<RecordValues, Set<string>>();
  private reportBinding?: number;

  /** XF390:168–177: one binding set per block, not per table or per row. */
  setReportDetailScope(scope: RecordValues, keys: string[], sources: string[]) {
    this.reportDetailScopes.add(scope);
    this.reportDetailKeys.set(scope, keys);
    this.reportDetailSources.set(scope, new Set(sources));
  }
  /** Reachable metadata is not a declared native column (:168–173,467–485). */
  isReportReadSource(scope: RecordValues, source: string) {
    return this.reportDetailScopes.has(scope)
      ? !!this.reportDetailSources.get(scope)?.has(source)
      : Object.hasOwn(scope, source);
  }
  isReportDetailScope(scope: RecordValues) {
    return this.reportDetailScopes.has(scope);
  }
  private closed = false;
  private asyncVm?: QuickJSAsyncContext;
  private control?: RuleControl;
  private aggregateLoadCancel?: () => void;
  private sessionTableCopy?: (args: unknown[]) => Promise<number>;
  private offerLog?: (text: string) => void;
  private syncControl?: (input: { action: string; args: unknown[] }) => unknown;

  /** Legacy synchronous list queries still execute standard checkpoint APIs.
   * Only the guest script turn permits them; serializers/getters stay guarded. */
  enableSyncControl(
    control: (input: { action: string; args: unknown[] }) => unknown,
    onWrite: () => void,
  ) {
    // An async VM cannot suspend through a legacy synchronous /query turn.
    // Keep its original serializer/checkpoint guard around the Asyncify bridge.
    if (this.asyncVm) return;
    this.syncControl = control;
    this.onWrite = onWrite;
  }
  /** Preserve this one actionable host refusal through the async guest bridge. */
  private timerPreviewFailure?: TimerPreviewBoundaryError;
  generatedReadFailures = 0;
  onGeneratedReadFailure?: (message: string) => void;
  onEvaluatorStatementDiagnostic?: (message: string) => void;

  logGeneratedReadFailure(error: Error) {
    this.generatedReadFailures++;
    this.onGeneratedReadFailure?.(error.message);
  }
  private onWrite?: () => void;
  private batchEditing = false;
  #syncMainSignal = false;
  private classifyBatchHostFailure = false;
  private recoverBatchEvaluatorInsert?: (message: string) => boolean;

  /** SubList is the Evaluator's exception-handler owner only during late detail BU. */
  beginBatchDetailValidation(recover: (message: string) => boolean) {
    this.recoverBatchEvaluatorInsert = recover;
    return () => {
      this.recoverBatchEvaluatorInsert = undefined;
    };
  }

  /** Narrow native recovery must not confuse an adapter rejection with a rule throw. */
  beginBatchUpdateFaultBoundary() {
    const previous = this.classifyBatchHostFailure;
    this.classifyBatchHostFailure = true;
    return () => {
      this.classifyBatchHostFailure = previous;
    };
  }

  private batchHostError(error: unknown) {
    return this.classifyBatchHostFailure && !(error instanceof TimerPreviewBoundaryError)
      ? terminalHostError(error)
      : error;
  }
  private batchFieldScopes = new WeakSet<RecordValues>();
  private batchScope?: RecordValues;

  /** Distinguish batch fields from detail columns even in self-referential definitions. */
  setBatchFieldScope(scope: RecordValues) {
    this.batchFieldScopes.add(scope);
    this.batchScope = scope;
    this.setBatchEditing(true);
  }

  /** XF110 main/sublist bindings are separate; retain their objects in the shared VM. */
  setBatchEditing(editing: boolean) {
    if (this.batchEditing === editing) return;
    if (editing && this.borrowedList && !this.borrowedList.sublist)
      throw new OwnerTurnInvariantError(
        'registration',
        'Owner close: XF110 SubList receiver is not registered.',
      );
    this.batchEditing = editing;
    if (this.vm) {
      this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
      this.serialize(`__setBatchEditing(${editing})`).dispose();
    }
  }

  constructor(
    private readonly db: DatabaseSync | undefined,
    private document: ModelDocument,
    private functionId = '',
    private parameters: ScriptParameters = {},
    private transfer?: MapTransfer,
    private initialReturn?: InitialReturnEdits,
    ownerClose?: OwnerCloseReceivers,
    private readonly registeredProjection?: RegisteredOfferProjection,
    borrowedList?: BorrowedInvocationBinding,
    private readonly syncRead?: SyncReadBinding,
    private readonly borrowedHeader?: BorrowedInvocationBinding,
  ) {
    if (
      borrowedHeader &&
      (!db ||
        borrowedList ||
        syncRead ||
        !registeredProjection ||
        !['XF200', 'XF290', 'XF300', 'XF310', 'XF390'].includes(ownerClose?.main?.kind ?? ''))
    )
      throw terminalHostError(new Error('Invalid fixed-view borrowed form binding.'));
    if (syncRead && (!db || borrowedList || !registeredProjection || !ownerClose?.main))
      throw terminalHostError(new Error('Invalid synchronous read binding.'));
    if (borrowedList) {
      if (
        !registeredProjection ||
        !ownerClose?.main ||
        (borrowedList.sublist
          ? !db || ownerClose.main.kind !== 'XF110' || !ownerClose.sublist
          : !!db || !!ownerClose.sublist) ||
        (ownerClose.main.kind !== 'XF100' && ownerClose.main.kind !== 'XF110')
      )
        throw terminalHostError(new Error('Owner close: invalid borrowed list binding.'));
      this.borrowedList = Object.freeze({ ...borrowedList });
    } else if (!db) throw terminalHostError(new Error('Missing rule connection.'));
    registeredProjection?.assertReceiver(ownerClose?.main, db);
    this.statementTurn = db && operatorStatementTurn(db);
    if ((syncRead || borrowedHeader) && this.statementTurn)
      throw terminalHostError(new Error('Mixed read-owner statement policy.'));
    if (ownerClose) {
      const kind = document.functions.find((fn) => fn.id === functionId)?.type;
      if (
        (ownerClose.main && ownerClose.main.kind !== kind) ||
        (ownerClose.sublist && (kind !== 'XF110' || ownerClose.sublist.kind !== 'XF110_SubList'))
      )
        throw terminalHostError(new Error('Owner close: invalid VM receiver binding.'));
      this.ownerClose = Object.freeze({ ...ownerClose });
    }
  }

  #ownerlessLogin = false;
  #loginStatus?: () => LoginScriptStatus;
  #restrictedLoginClose: () => boolean = () => false;

  #independent?: {
    admission: ReturnType<IndependentOperators>;
    notice?: (text: string) => void;
    admittedTurn?: () => boolean;
  };

  bindIndependentOperators(
    admission: ReturnType<IndependentOperators>,
    notice?: (text: string) => void,
    admittedTurn?: () => boolean,
  ) {
    if (this.vm || this.closed || this.#independent)
      throw new Error('Invalid independent operator binding.');
    this.#independent = { admission, notice, admittedTurn };
    return this;
  }

  /** Startup LoginScript has a Session, not a function owner or owner Map. */
  static forOwnerlessLogin(
    db: DatabaseSync,
    document: ModelDocument,
    loginStatus?: () => LoginScriptStatus,
    restrictedLoginClose?: () => boolean,
  ) {
    const rules = new RuleExecution(db, document);
    rules.#ownerlessLogin = true;
    rules.#loginStatus = loginStatus;
    if (restrictedLoginClose) rules.#restrictedLoginClose = restrictedLoginClose;
    return rules;
  }

  /** A native boundary signals the live receiver, without running fresh guest source. */
  signalOwnerClose(owner: OwnerClose, signal: Exclude<OwnerCloseSignal, { origin: 'setter' }>) {
    if (!this.ownerCloseBridge)
      throw terminalHostError(new Error('Owner close: no active VM binding.'));
    // An executing borrowed rule can report its own constructor/dispatch
    // signal but cannot acquire a fresh budget or signal from serialization.
    if (this.ruleBodyTurns || this.serializationTurns || this.pendingHostControls)
      return this.ownerCloseBridge.signal(owner, signal);
    const previous = this.deadline;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    try {
      this.ownerCloseBridge.signal(owner, signal);
    } finally {
      this.deadline = previous;
    }
  }

  async enableAsync(
    control: RuleControl,
    onWrite?: () => void,
    offerLog?: (text: string) => void,
    aggregateLoadCancel?: () => void,
  ) {
    if (this.vm || this.closed || (this.syncRead && !this.syncRead.suspendRecordCommit))
      throw new Error('ルール開始前に対話実行を設定してください。');
    if (
      aggregateLoadCancel &&
      (!this.registeredProjection || this.ownerClose?.main?.kind !== 'XF310')
    )
      throw terminalHostError(new Error('Unregistered XF310 load cancellation.'));
    this.asyncVm = await newAsyncContext();
    this.control = control;
    this.aggregateLoadCancel = aggregateLoadCancel;
    this.offerLog = offerLog;
    this.onWrite = onWrite;
  }

  enableSessionTableCopy(copy: (args: unknown[]) => Promise<number>) {
    if (
      this.vm ||
      this.closed ||
      this.syncRead ||
      !(this.borrowedRules ? this.registeredProjection : this.asyncVm && this.control)
    )
      throw terminalHostError(new Error('Unregistered retained Session table copy.'));
    this.sessionTableCopy = copy;
  }

  get interactive() {
    return !!this.asyncVm;
  }

  get inBatchEditing() {
    return this.batchEditing;
  }

  private context(): ContextWithoutGuestExecution;
  private context(turn: HostSerializationTurn | typeof ruleBodyTurn): QuickJSContext;
  private context(_turn?: HostSerializationTurn | typeof ruleBodyTurn) {
    if (this.terminalHostFailure) throw this.terminalHostFailure;
    if (this.registeredProjection?.failure) throw this.registeredProjection.failure;
    if (this.vmFailure) throw new RuleVMError(this.vmFailure);
    if (this.closed) throw new Error('終了したルール実行は再利用できません。');
    if (this.vm) return this.vm;
    if (this.borrowedList && !this.asyncVm)
      throw terminalHostError(new Error('Borrowed main lists require retained async rules.'));
    const vm = this.asyncVm ?? quickJS.newContext();
    this.vm = vm;
    const json = vm.getProp(vm.global, 'JSON');
    try {
      this.trustedParser = vm.getProp(json, 'parse');
    } finally {
      json.dispose();
    }
    vm.runtime.setMemoryLimit(16 * 1024 * 1024);
    vm.runtime.setMaxStackSize(256 * 1024);
    vm.runtime.setInterruptHandler(() => {
      // The suspended owner's host turn is not guest work. A synchronous
      // recovery/serialization turn can invoke guest getters and MUST keep its
      // own deadline even while the original async control is still pending.
      if (this.retired) return true;
      if (this.pendingHostControls && !this.synchronousTurns) return false;
      if (Date.now() <= this.deadline) return false;
      this.vmFailure ??= 'ルールの実行時間が上限を超えました。';
      return true;
    });
    const db = this.db!; // Legacy bridges requiring a fixed connection aren't used by owner reads.
    const borrowedList = this.borrowedList;
    const borrowed = this.borrowedRules;
    const noteWrite = () => {
      if (!isOfferProjection(db)) TableEvaluators.noteWrite(db, () => this.onWrite?.());
    };
    const methods = borrowed ? undefined : sessionApi(db, this.document, undefined, noteWrite);
    if (methods && this.#loginStatus) methods.getStatus = this.#loginStatus;
    const sessionMethods = borrowedRuleSessionMethods;
    const files = scriptFileOperators();
    const nativeEvaluatorInsertAC = vm.newFunction('__nativeEvaluatorInsertAC', () =>
      this.recoverBatchEvaluatorInsert && !this.terminalHostFailure && !this.vmFailure
        ? vm.true
        : vm.false,
    );
    const bridgeHandles = new Map<string, QuickJSHandle>();
    bridgeHandles.set('__nativeEvaluatorInsertAC', nativeEvaluatorInsertAC);
    const evaluatorReceiver = () =>
      this.batchEditing ? this.ownerClose?.sublist : this.ownerClose?.main;
    const evaluatorBinding = this.ownerClose?.main?.transaction;
    const evaluatorCoordinator = evaluatorBinding?.coordinator;
    const ownerType = this.document.functions.find((fn) => fn.id === this.functionId)?.type;
    const directEvaluatorTurn =
      ownerType === 'XF200' ? this.syncRead?.directRecordStatements : undefined;
    const boundEvaluatorTurn = directEvaluatorTurn ?? this.syncRead?.aggregateEvaluatorStatements;
    // Main lists lend their active view only during the owner turn. The
    // Evaluator registry follows that use-right, not a cached SQLite handle.
    // The private 7c reader has no such Evaluator admission; the real direct
    // aggregate explicitly registers its statement lane.
    const coordinatedEvaluator =
      (!this.syncRead || boundEvaluatorTurn || this.syncRead.suspendRecordCommit) &&
      !!this.registeredProjection &&
      evaluatorCoordinator instanceof ApplicationTransactionCoordinator &&
      evaluatorBinding?.owner
        ? {
            coordinator: evaluatorCoordinator as ApplicationTransactionCoordinator<DatabaseSync>,
            owner: evaluatorBinding.owner,
          }
        : undefined;
    this.hasOwnerEvaluator = coordinatedEvaluator !== undefined;
    const evaluators =
      borrowed && !coordinatedEvaluator
        ? undefined
        : new TableEvaluators(
            coordinatedEvaluator ?? db,
            this.document,
            this.functionId,
            noteWrite,
            (message) =>
              !this.terminalHostFailure &&
              !this.vmFailure &&
              !!this.recoverBatchEvaluatorInsert?.(message),
            boundEvaluatorTurn ?? this.statementTurn,
            !!this.borrowedHeader && (ownerType === 'XF290' || ownerType === 'XF390'),
            !!boundEvaluatorTurn,
            this.syncRead?.notice ?? borrowed?.notice,
            this.syncRead?.reserveEvaluatorNumbers,
          );
    this.evaluators = evaluators;
    let evaluatorSignalling = false;
    const evaluateOnView = <T>(validate: (view: DatabaseSync) => T) =>
      borrowed
        ? borrowed.withView(validate)
        : coordinatedEvaluator!.coordinator.manual(coordinatedEvaluator!.owner, validate);
    const assertEvaluatorTurn = () => {
      if (
        this.closed ||
        !this.ruleBodyTurns ||
        this.serializationTurns ||
        this.pendingHostControls ||
        this.vmFailure ||
        Date.now() > this.deadline
      )
        throw new Error('TableEvaluator: not an active owner rule turn.');
      this.registeredProjection!.authorize();
      evaluateOnView((view) => {
        if ((db && view !== db) || operatorStatementTurn(view) !== this.statementTurn)
          throw new Error('TableEvaluator: owner view or statement policy changed.');
        if (!isProvisionalRowAdmission(view)) assertTransactionCheckpointAllowed(view);
      });
    };
    const nativeEvaluator =
      coordinatedEvaluator &&
      ownerEvaluatorBoundary(
        evaluators!,
        () => {
          const owner = evaluatorReceiver();
          return owner?.transaction?.owner === coordinatedEvaluator.owner &&
            owner.transaction.coordinator === coordinatedEvaluator.coordinator
            ? owner
            : undefined;
        },
        (owner, signal) => {
          evaluatorSignalling = true;
          try {
            this.ownerCloseBridge!.signal(owner, signal);
          } finally {
            evaluatorSignalling = false;
          }
        },
        () => evaluateOnView(assertTransactionCheckpointAllowed),
        !!this.borrowedHeader && (ownerType === 'XF290' || ownerType === 'XF390'),
      );
    if (this.ownerClose) {
      this.ownerCloseBridge = new OwnerCloseBridge(vm, {
        ...(borrowed ? { withConnection: borrowed.withView } : { db }),
        receiver: () =>
          this.batchEditing && !this.#syncMainSignal
            ? this.ownerClose!.sublist
            : this.ownerClose!.main,
        serialization: () => this.serializationTurns > 0,
        failure: () => this.terminalHostFailure ?? this.registeredProjection?.failure,
        guard: (signal) => {
          if (this.closed || this.pendingHostControls)
            throw new Error('Owner close: the rule VM is not on its guest turn.');
          if (this.vmFailure || Date.now() > this.deadline)
            throw new RuleVMError(this.vmFailure ?? 'ルールの実行時間が上限を超えました。');
          if (this.ruleBodyTurns && signal.origin !== 'setter' && !borrowed && !evaluatorSignalling)
            throw new Error('Owner close: a host signal requires an idle rule VM.');
          evaluators?.assertActive();
          if (!borrowed) this.registeredProjection?.authorize();
          this.countApi();
        },
        rememberFailure: (error) => this.rememberHostFailure(error),
      });
      bridgeHandles.set('__ownerClose', this.ownerCloseBridge.createFunction(this.ownerClose.main));
      if (ownerType === 'XF110')
        bridgeHandles.set(
          '__ownerCloseSublist',
          this.ownerCloseBridge.createFunction(this.ownerClose.sublist, '__ownerCloseSublist'),
        );
      bridgeHandles.set(
        '__refuseSessionTableOperator',
        vm.newFunction('__refuseSessionTableOperator', () => {
          const operation = 'Session TableOperator factory';
          const error =
            this.serializationTurns || this.registeredProjection?.serializing
              ? terminalHostError(new Error('Webの画面表示中は実行できません: ' + operation))
              : new OwnerTurnInvariantError(
                  'registration',
                  'Owner close: independent Session binding required: ' + operation,
                );
          this.rememberHostFailure(error);
          throw this.terminalHostFailure;
        }),
      );
    }
    // The stage 2b probe is not a borrowed execution graph. An accidental
    // private-to-legacy dispatch must stop before child input or SQL (2c/3a).
    const legacyOnly = (operation: string) => {
      if (this.ownerClose) {
        const error = new OwnerTurnInvariantError(
          'registration',
          'Owner close: legacy dispatch refused: ' + operation,
        );
        this.rememberHostFailure(error);
        throw error;
      }
    };
    const guardProjected = (operation: string) => {
      if (this.registeredProjection?.serializing)
        throw this.registeredProjection.poison(
          new Error('Webの画面表示中は実行できません: ' + operation),
        );
    };
    const guardControl = (action: string) => {
      guardProjected(action);
      if (borrowed) {
        if (this.serializationTurns || !this.ruleBodyTurns || this.pendingHostControls) {
          const error = terminalHostError(
            new Error(
              borrowedList
                ? 'Borrowed list control outside a rule turn.'
                : 'Sync read control outside a rule turn.',
            ),
          );
          this.rememberHostFailure(error);
          throw error;
        }
      } else if (action !== 'status' && action !== 'log') legacyOnly(action);
    };
    const bridge = <T>(name: string, run: (input: T) => unknown) => {
      const handle = vm.newFunction(name, (request) => {
        const input = this.bridgeInput<T>(vm, request);
        // Abort is a validated cleanup-only operation. Exhausting an API quota
        // must not prevent a guest finally from releasing its own savepoint.
        const cleanup = name === '__evaluator' && (input as EvaluatorRequest).action === 'abort';
        if (this.terminalHostFailure && !cleanup) throw this.terminalHostFailure;
        if (!cleanup) this.countApi();
        try {
          if (this.#restrictedLoginClose() && name !== '__session')
            throw terminalHostError(new Error('強制終了のLoginScriptでは外部操作はできません。'));
          return vm.newString(JSON.stringify(run(input) ?? null));
        } catch (error) {
          const failure = this.batchHostError(error);
          this.rememberHostFailure(failure);
          throw failure;
        }
      });
      bridgeHandles.set(name, handle);
    };
    bridge('__successorSetterFailure', (input: { source: string; message: string }) => {
      const failure = terminalHostError(
        new StorageError(
          `XF200 FunctionAfterInsert: ${input.source}: ${input.message} (D16(a))`,
          422,
          input.source,
        ),
      );
      this.rememberHostFailure(failure);
      throw failure;
    });
    bridge(
      '__scriptedReferenceListAssignment',
      (input: {
        source: string;
        value: string;
        previous: string | null;
        scope: RecordValues;
        controls: Record<string, { editable: boolean; enabled: boolean; visible: boolean }>;
        editable: boolean;
      }) => {
        const fn = this.document.functions.find((item) => item.id === this.functionId);
        const table = fn && this.document.tables.find((item) => item.id === fn.table);
        if (!this.db || !fn || fn.type !== 'XF200' || !table) return null;
        const controls = Object.fromEntries(
          Object.entries(this.scriptedReferenceListControls).map(([source, control]) => {
            const live = input.controls[source];
            return [
              source,
              {
                ...control,
                editable:
                  (this.scriptedReferenceListStaticEditable[source] ?? control.editable) &&
                  control.enabled &&
                  (live?.editable ?? true) &&
                  (live?.enabled ?? true),
                enabled: control.enabled && (live?.enabled ?? true),
                visible: control.visible && (live?.visible ?? true),
              },
            ];
          }),
        ) as RecordDialog['controls'];
        const candidates = recordListCandidates(
          this.db,
          this.document,
          table,
          fn,
          input.source,
          input.scope,
          controls,
        );
        const requested = driverPromptTrim(input.value);
        const previous = input.previous === null ? '' : driverPromptTrim(input.previous);
        const selected =
          candidates.find((candidate) => candidate.label === requested) ??
          candidates.find((candidate) => candidate.label === previous) ??
          candidates[0];
        const sourceControl = controls[input.source];
        const linkedValues =
          this.scriptedReferenceListVisible &&
          input.editable &&
          sourceControl?.editable !== false &&
          sourceControl?.enabled !== false
            ? (selected?.key ?? null)
            : null;
        if (this.activeScriptScope && selected) {
          this.activeScriptScope[input.source] = selected.label;
          if (linkedValues) Object.assign(this.activeScriptScope, linkedValues);
        }
        return {
          candidates: candidates.map(({ label, key }) => ({ label, key })),
          selectedLabel: selected?.label ?? '',
          linkedValues,
        };
      },
    );
    const adapterRefusal = vm.newFunction('__adapterRefusal', (error) => {
      // Read only a plain string message through the VM, without guest coercion.
      this.rememberHostFailure(terminalHostError(adapterTransferError(vm, error)));
    });
    bridgeHandles.set('__adapterRefusal', adapterRefusal);
    const refuseTransport = vm.newFunction('__refuseGuestTransport', (detail) => {
      try {
        throw terminalHostError(
          new Error(
            'Webのスクリプト転送ではこの値を読み取れません: ' + primitiveGuestString(vm, detail),
          ),
        );
      } catch (error) {
        this.rememberHostFailure(error);
        throw error;
      }
    });
    bridgeHandles.set('__refuseGuestTransport', refuseTransport);
    const evaluatorTurn = <T>(run: () => T) => {
      try {
        assertEvaluatorTurn();
        return run();
      } catch (error) {
        throw terminalHostError(error);
      }
    };
    bridge('__evaluator', (input: EvaluatorRequest) => {
      if (nativeEvaluator)
        return evaluatorTurn(() => {
          const log = this.onEvaluatorStatementDiagnostic;
          const release =
            input.action === 'persistWrite' && this.statementTurn && log
              ? bindOperatorStatementLog(this.statementTurn, (entry) =>
                  log(formatStatementDiagnostic(entry)),
                )
              : undefined;
          try {
            return nativeEvaluator.request(input);
          } finally {
            release?.();
          }
        });
      legacyOnly('Evaluator');
      return evaluators!.request(input);
    });
    bridge('__evaluatorCompile', (input: EvaluatorProgramRequest) => {
      if (nativeEvaluator) return evaluatorTurn(() => nativeEvaluator.program(input));
      legacyOnly('Evaluator');
      return evaluators!.program(input);
    });
    const shared = scriptFunctionsText(this.document.scripts);
    const pending = new Map<number, { cache: string; source: string }>();
    let nextProgram = 0;
    bridge('__dynamicProgram', (input: string | number) => {
      guardProjected('executeScript');
      if (typeof input === 'number') {
        const selected = pending.get(Math.abs(input));
        pending.delete(Math.abs(input));
        if (selected && input > 0 && !this.dynamicScripts.has(selected.cache))
          this.dynamicScripts.set(selected.cache, selected.source);
        return null;
      }
      const assembled = assembleScript(input, shared, ownerType === 'XF000');
      if (assembled === undefined) return null;
      const cache =
        ownerType === 'XF100' || (ownerType === 'XF110' && !this.batchEditing)
          ? 'list'
          : (ownerType === 'XF300' || ownerType === 'XF390') && this.dynamicTab !== null
            ? 'detail:' + this.dynamicTab
            : undefined;
      const saved = cache === undefined ? undefined : this.dynamicScripts.get(cache);
      const source = saved ?? assembled;
      const program =
        ownerType === 'XF390'
          ? {
              ...retainedOwnerProgram(source, 'XF390 executeScript'),
              binding: this.reportBinding ?? null,
            }
          : { text: source };
      if (cache === undefined || saved !== undefined) return program;
      pending.set(++nextProgram, { cache, source });
      return { ...program, token: nextProgram };
    });
    bridge('__session', (input: { name: string; args: unknown[] }) => {
      if (this.#restrictedLoginClose()) {
        if (!restrictedLoginSessionMethods.has(input.name))
          throw terminalHostError(
            new Error('強制終了のLoginScriptではこのSession APIは使えません。'),
          );
        return methods![input.name]!(...input.args);
      }
      guardProjected(input.name);
      if (borrowed) {
        if (!this.ruleBodyTurns || this.serializationTurns)
          throw new OwnerTurnInvariantError(
            'turn',
            'Owner close: Session API outside the live rule turn.',
          );
        const { name, args } = admittedSessionRequest(input, sessionMethods);
        const began = Date.now();
        const result = borrowed.withView((view) =>
          name === 'setSystemVariant'
            ? writeBorrowedSystemVariant(view, this.document, args[0], args[1])
            : fileOperatorMethods.includes(name)
              ? files(view, name, args)
              : sessionApi(view, this.document, undefined, undefined, borrowed.sessionNumbers)[
                  name
                ]!(...args),
        );
        if (regulatedSessionMethods.includes(name)) this.deadline += Date.now() - began;
        return result;
      }
      legacyOnly('Session');
      evaluators!.assertActive();
      if (!Object.hasOwn(methods!, input.name))
        throw terminalHostError(new Error('未対応のSession APIです: ' + input.name));
      const began = Date.now();
      const result = methods![input.name]!(...input.args);
      // A thrown refusal/argument error earns no host-time credit.
      if (regulatedSessionMethods.includes(input.name)) this.deadline += Date.now() - began;
      return result;
    });
    const independentAdmission =
      this.#independent?.admission ??
      this.borrowedList?.independent ??
      this.borrowedHeader?.independent;
    const independent =
      independentAdmission &&
      installIndependentOperators(
        vm,
        independentAdmission,
        this.functionId,
        (run) => {
          try {
            if (this.terminalHostFailure) throw this.terminalHostFailure;
            if (
              !this.ruleBodyTurns ||
              this.serializationTurns ||
              this.pendingHostControls ||
              this.registeredProjection?.serializing ||
              this.#restrictedLoginClose() ||
              this.#independent?.admittedTurn?.() === false
            )
              throw new Error('Independent Session operator outside its rule turn.');
            this.countApi();
            if (borrowed) borrowed.withView(authorizeConnection);
            else {
              this.registeredProjection?.authorize();
              authorizeConnection(db);
            }
          } catch (error) {
            const failure = terminalHostError(error);
            this.rememberHostFailure(failure);
            throw failure;
          }
          try {
            return run();
          } catch (error) {
            this.rememberHostFailure(error);
            throw error;
          }
        },
        (message) =>
          (
            this.#independent?.notice ??
            borrowed?.notice ??
            this.offerLog ??
            this.onGeneratedReadFailure ??
            this.statementTurn?.notice
          )?.(message),
      );
    const workspaceView =
      borrowed?.withView ??
      (coordinatedEvaluator &&
        (<T>(work: (view: DatabaseSync) => T) =>
          coordinatedEvaluator.coordinator.manual(coordinatedEvaluator.owner, work)));
    const workspaceReplay = !!independent && !!workspaceView;
    if (workspaceReplay) {
      const notice = (text: string) =>
        (this.#independent?.notice ?? this.offerLog ?? this.onGeneratedReadFailure)?.(text);
      installWorkspaceSqlReplay(
        vm,
        (run) => {
          if (this.terminalHostFailure) throw this.terminalHostFailure;
          try {
            guardProjected('SQL replay');
            if (!this.ruleBodyTurns || this.serializationTurns || this.pendingHostControls)
              throw terminalHostError(new Error('Workspace replay outside its rule turn.'));
            this.countApi();
            workspaceView!(authorizeConnection);
            return run();
          } catch (cause) {
            if (cause instanceof IndependentNativeException) throw cause.error;
            if (isIndependentOperatorNativeException(cause) && !isTerminalHostError(cause))
              throw cause;
            const error = terminalHostError(cause);
            this.rememberHostFailure(error);
            throw error;
          }
        },
        this.document,
        this.functionId,
        workspaceView!,
        (input, replay, replayInputs) =>
          workspaceView!((view) => {
            const result = executeWorkspaceOperator(view, {
              input,
              functionId: this.functionId,
              statement: { notice, replay, replayInputs },
            });
            if (result === undefined) throw new Error('No registered workspace replay lane.');
            return result;
          }),
        independent,
        nativeEvaluator
          ? (input) => {
              assertEvaluatorTurn();
              return evaluators!.diagnostic(input);
            }
          : undefined,
      );
    } else if (!borrowed)
      installSqlReplay(
        vm,
        db,
        this.document,
        this.functionId,
        evaluators!,
        (run) => {
          if (this.terminalHostFailure) throw this.terminalHostFailure;
          legacyOnly('SQL replay');
          this.countApi();
          try {
            return run();
          } catch (error) {
            this.rememberHostFailure(error);
            throw error;
          }
        },
        this.statementTurn,
        undefined,
        independent,
      );
    if (this.#ownerlessLogin)
      bridge(
        '__constructLoginOperator',
        (form: Extract<TableOperatorConstructionRequest['form'], { kind: 'named' | 'sql' }>) => {
          if (!this.ruleBodyTurns || this.serializationTurns)
            throw terminalHostError(new Error('Session factory outside a LoginScript rule turn.'));
          authorizeConnection(db);
          const result = classifyTableOperatorConstruction(db, this.document, {
            receiver: 'session',
            form,
          });
          if (result.outcome === 'refusal') {
            // Publish only the classifier's actionable diagnostic. The public
            // runtime route redacts StorageErrors and hides unexpected failures.
            const error = new StorageError(result.error.message, 422);
            error.cause = result.error;
            throw terminalHostError(error);
          }
          // No owner to signal, no Map to update and no turn to rewind.
          return result.outcome === 'constructor-failure' ? null : result;
        },
      );
    bridge('__table', (input: OperatorRequest) => {
      if (this.serializationTurns && this.registeredProjection?.serializing)
        return this.registeredProjection.table(input, this.functionId);
      if (workspaceReplay && !borrowed) {
        guardProjected('TableOperator');
        if (!this.ruleBodyTurns || this.serializationTurns || this.pendingHostControls)
          throw terminalHostError(new Error('Workspace operator outside its rule turn.'));
        return workspaceView!((view) => {
          authorizeConnection(view);
          if (input.resolveTable)
            return executeTableOperator(view, this.document, input, this.functionId);
          try {
            const result = executeWorkspaceOperator(view, {
              input,
              functionId: this.functionId,
              statement: { notice: (text) => this.onGeneratedReadFailure?.(text) },
            });
            if (result === undefined)
              throw terminalHostError(new Error('No registered workspace operator lane.'));
            return result;
          } catch (error) {
            if (error instanceof IndependentNativeException) throw error.error;
            throw terminalHostError(error);
          }
        });
      }
      legacyOnly('TableOperator');
      evaluators!.assertActive();
      return dispatchTableOperator(
        db,
        this.document,
        input,
        this.functionId,
        () => evaluators!.noteWrite(),
        this.statementTurn,
      );
    });
    if (borrowed) {
      const execute = (input: OperatorRequest) =>
        this.syncRead
          ? this.syncRead.execute(input)
          : borrowedList?.execute
            ? borrowedList.execute(input)
            : borrowed.withView((view) => {
                try {
                  return executeTableOperator(view, this.document, input, this.functionId, {
                    throwWriteFailure: true,
                  });
                } catch (error) {
                  // The separate statement-outcome harness isn't bound to this list
                  // graph. An unclassified SQL/metadata failure must poison commit.
                  throw terminalHostError(error);
                }
              });
      bridge(
        '__borrowedXf000',
        (
          input:
            | { action: 'construct'; request: TableOperatorConstructionRequest }
            | { action: 'execute'; receiver: string; request: OperatorRequest }
            | { action: 'refer'; text: string }
            | { action: 'referExecute' | 'referFound'; text: string; slot: number }
            | { action: 'order'; length: number }
            | { action: 'dispatchCatch' },
        ) => {
          if (this.pendingHostControls || (!this.ruleBodyTurns && !this.serializationTurns))
            throw terminalHostError(new Error('Borrowed list operator outside its VM turn.'));
          switch (input.action) {
            case 'construct':
              if (input.request.receiver !== 'owner') break;
              return this.listConstruct(input.request);
            case 'execute':
              if (input.receiver !== 'owner') break;
              if (this.serializationTurns)
                return this.registeredProjection!.table(input.request, this.functionId);
              return execute(input.request);
            case 'order':
              operatorInputLimit('setOrderBy', input.length);
              return null;
            case 'refer': {
              if (!borrowedList)
                throw terminalHostError(
                  new Error('Refer operator requires an active list receiver.'),
                );
              guardProjected('getReferOperator');
              borrowedList.withView(() => {});
              const key = rawReferKey(input.text);
              const hit = this.listRefers.get(key);
              if (hit?.lent)
                return {
                  slot: hit.slot,
                  found: hit.found,
                  noRelation: !hit.rows,
                  scanFailed: this.listReferHasNull,
                };
              if (!hit && this.listReferHasNull) return { scanFailed: true };
              const entry = hit ?? this.createListRefer(key, { kind: 'sql', text: input.text });
              if (!entry) return {};
              entry.lent = true;
              return {
                slot: entry.slot,
                binding: entry.binding,
                found: entry.found,
                rows: entry.rows,
                scanFailed: this.listReferHasNull,
              };
            }
            case 'referExecute':
            case 'referFound': {
              if (!borrowedList)
                throw terminalHostError(
                  new Error('Refer operator requires an active list receiver.'),
                );
              guardProjected('getReferOperator');
              const entry = this.listRefers.get(rawReferKey(input.text));
              if (!entry || !entry.lent || entry.slot !== input.slot) break;
              if (input.action === 'referFound') {
                if (entry.rows?.length) entry.found = true;
                return null;
              }
              const rows = execute({
                operation: entry.binding.operation,
                table: entry.binding.tableId,
                sqlConstructor: true,
                sqlText: input.text,
                keys: [],
                order: '',
                fields: '',
                distinct: false,
              });
              if (Array.isArray(rows)) this.saveListReferRows(entry, rows);
              return rows;
            }
            case 'dispatchCatch': {
              const error = (borrowedList ?? this.borrowedHeader)?.takeDispatchError();
              if (!error) break;
              this.signalOwnerClose(
                this.batchEditing ? this.ownerClose!.sublist! : this.ownerClose!.main!,
                { origin: 'native-catch', error },
              );
              return null;
            }
          }
          throw new OwnerTurnInvariantError(
            'protocol',
            'Owner close: invalid borrowed operator dispatch.',
          );
        },
      );
    }
    const activity = executionActivityScope();
    if (this.offerLog)
      bridge('__processLog', (text: string) => {
        guardProjected('log');
        const result = this.offerLog!(text);
        recordActivityLine(activity, 'log', [text]);
        return result;
      });
    const cancelAggregateLoad = this.aggregateLoadCancel;
    if (cancelAggregateLoad) {
      // Only empty-message cancel is registered. A separate synchronous
      // bridge cannot suspend or grant dialog/checkpoint authority.
      bridgeHandles.set(
        '__cancelAggregateLoad',
        vm.newFunction('__cancelAggregateLoad', () => {
          const previousFailure = this.terminalHostFailure ?? this.registeredProjection?.failure;
          if (previousFailure) throw previousFailure;
          try {
            guardProjected('cancel');
            if (
              this.closed ||
              this.serializationTurns ||
              !this.ruleBodyTurns ||
              this.pendingHostControls ||
              isOfferProjection(db)
            )
              throw new Error('Invalid XF310 load cancellation turn.');
            if (this.vmFailure || Date.now() > this.deadline)
              throw new RuleVMError(this.vmFailure ?? 'ルールの実行時間が上限を超えました。');
            this.countApi();
            if (this.borrowedHeader) this.borrowedHeader.withView(authorizeConnection);
            else evaluators!.assertActive();
            cancelAggregateLoad();
          } catch (error) {
            const refusal = terminalHostError(error);
            this.rememberHostFailure(refusal);
            throw refusal;
          }
        }),
      );
    }
    if (this.asyncVm && this.control) {
      const handle = this.asyncVm.newAsyncifiedFunction('__control', (request, args) => {
        if (this.terminalHostFailure) throw this.terminalHostFailure;
        this.countApi();
        const input = this.controlInput(vm, request, args);
        guardControl(input.action);
        evaluators?.assertActive();
        // Keep rejection synchronous: recovery getters may not create a Promise
        // or checkpoint. A rejected validation must not replenish its deadline.
        const checkpoint = ['commit', 'rollback', 'copyTableRecords'].includes(input.action);
        if (!borrowedList && checkpoint) {
          try {
            assertTransactionCheckpointAllowed(db);
          } catch (error) {
            this.rememberHostFailure(error);
            throw error;
          }
        }
        // Asyncify can resume a getter after this synchronous SQL boundary
        // closes. Do not dispatch operations that can escape it.
        if (!borrowedList && isOfferProjection(db)) {
          const error = terminalHostError(
            new Error('Webの画面表示中は対話・子処理を実行できません。'),
          );
          this.rememberHostFailure(error);
          throw error;
        }
        if (evaluators?.inOperation && checkpoint)
          throw new Error('TableEvaluatorの更新ルール内では取引の確定・取消はできません。');
        const began = Date.now(),
          guestDeadline = this.deadline;
        this.pendingHostControls++;
        return (async () => {
          this.timerPreviewFailure = undefined;
          let completed = false;
          try {
            let value: unknown = null;
            if (progressControl(activity, input, true))
              await yieldActivityProgress(activity, input.action === 'progressTick');
            else if (input.action === 'copyTableRecords' && this.sessionTableCopy)
              value = await this.sessionTableCopy(input.args);
            else value = await this.control!(input);
            recordActivityLine(activity, input.action, input.args);
            const response = vm.newString(JSON.stringify(value));
            completed = true;
            return response;
          } catch (error) {
            const failure = this.batchHostError(error);
            this.rememberHostFailure(failure);
            if (failure === retireBorrowedWait) return vm.null;
            if (error instanceof TimerPreviewBoundaryError) this.timerPreviewFailure = error;
            throw failure;
          } finally {
            this.pendingHostControls--;
            // Child graph/recovery serializers have independent synchronous
            // deadlines. Never adopt those as a fresh budget for this caller.
            // Rejected handlers earn no credit even if their errors are caught.
            this.deadline = guestDeadline + (completed ? Date.now() - began : 0);
          }
        })();
      });
      bridgeHandles.set('__control', handle);
    } else if (this.syncRead) {
      bridgeHandles.set(
        '__control',
        vm.newFunction('__control', (kind, request) => {
          if (this.terminalHostFailure) throw this.terminalHostFailure;
          this.countApi();
          try {
            const input = this.controlInput(vm, kind, request);
            guardControl(input.action);
            const result = progressControl(activity, input) ? null : this.syncRead!.control(input);
            recordActivityLine(activity, input.action, input.args);
            return vm.newString(JSON.stringify(result ?? null));
          } catch (error) {
            const failure = terminalHostError(error);
            this.rememberHostFailure(failure);
            throw failure;
          }
        }),
      );
    } else
      bridge('__control', (input: { action: string; args: unknown[] }) => {
        guardControl(input.action);
        evaluators!.assertActive();
        if (isOfferProjection(db))
          throw terminalHostError(new Error('Webの画面表示中は対話・子処理を実行できません。'));
        const scope = this.#ownerlessLogin ? executionActivityScope() : activity;
        if (progressControl(scope, input)) return null;
        if (scope && !this.syncControl && (input.action === 'status' || input.action === 'log')) {
          recordActivityLine(scope, input.action, input.args);
          return null;
        }
        if (this.syncControl) {
          if (['commit', 'rollback'].includes(input.action)) {
            assertTransactionCheckpointAllowed(db);
            if (evaluators!.inOperation)
              throw new Error('TableEvaluatorの更新ルール内では取引の確定・取消はできません。');
          }
          const result = this.syncControl(input);
          recordActivityLine(activity, input.action, input.args);
          return result;
        }
        if (input.action === 'cancel') {
          // Direct retained owner controls have no dialog to acknowledge for an
          // empty message. Match native continuation, not an empty host Error.
          if (
            String(input.args[0]) === '' &&
            ['XF100', 'XF200'].includes(
              this.document.functions.find((fn) => fn.id === this.functionId)?.type ?? '',
            )
          )
            return null;
          throw new Error(String(input.args[0]));
        }
        throw terminalHostError(
          new Error('この実行場面で未対応のInstance APIです: ' + input.action),
        );
      });
    const bridgeNames = [...bridgeHandles.keys()];
    try {
      using factory = this.unwrap(
        vm.evalCode(`( (${[...bridgeNames, ...(!this.offerLog ? ['__processLog'] : [])].join(',')}) => {
      ${guestIntrinsics}
      let __cells=Object.create(null);
      const __stageCells={main:__cells,sublist:Object.create(null)};
      const __scopes=Object.create(null);
      const __headerCells=Object.create(null);
      const __batchCells=Object.create(null);
      // Retained native Bindings are guest objects, never serialized snapshots.
      // Declaration lowering preserves ordinary JavaScript function-local scopes;
      // instance/Maps and inherited header cells stay actual shared guest objects.
      const __reportBindings=Object.create(null), __nativeEval=eval, __reportApply=Reflect.apply;
      const __reportCreate=Object.create, __reportAssign=Object.assign, __reportHasOwn=Object.hasOwn;
      const __reportDelete=Reflect.deleteProperty, __reportGlobal=globalThis, __reportProxy=Proxy, __reportHas=Reflect.has;
      const __newReportRunner=__nativeEval('(function(__reportScope){return function(__reportSource){with(__reportScope){return eval(__reportSource);}}})');
      const __reportUnscopables=Symbol.unscopables;
      function __newReportBinding() {
        const __reportLocals=__reportAssign(__reportCreate(null),__cells,{instance});
        const __reportDeclared=__reportCreate(null), __reportForwarded=__reportCreate(null);
        let __reportEntering=false;
        const __reportScope=new __reportProxy(__reportLocals, {
          has:(target,key)=>{
            if(key==='eval') return __reportEntering || __reportHas(__reportGlobal,key);
            if(typeof key!=='string' || key==='__reportSource' || key==='__reportScope') return false;
            if(__reportHasOwn(target,key)) return true;
            if(__reportHas(__reportGlobal,key)){__reportForwarded[key]=true;return true;}
            return !__reportForwarded[key];
          },
          get:(target,key)=>{
            if(key===__reportUnscopables) return undefined;
            if(key==='eval') {
              if(__reportEntering){__reportEntering=false;return __nativeEval;}
              return __reportGlobal.eval;
            }
            if(__reportHasOwn(target,key)) return target[key];
            if(__reportHas(__reportGlobal,key)) return __reportGlobal[key];
            if(!__identifier(key)) return undefined;
            try { return __nativeEval(key); } catch { return undefined; }
          },
          set:(target,key,value)=>{if(key==='eval') __reportGlobal.eval=value; else target[key]=value;return true;},
          deleteProperty:(target,key)=>!__reportDeclared[key] && __reportDelete(key==='eval' || !__reportHasOwn(target,key) ? __reportGlobal : target,key)
        });
        const __reportRun=__newReportRunner(__reportScope);
        const __reportReceiver={bindings:__reportLocals};
        return {bindings:__reportLocals,run(text,names){
          for(let i=0;i<names.length;i++) {
            const name=names[i]; __reportDeclared[name]=true;
            if(!__reportHasOwn(__reportLocals,name)) __reportLocals[name]=undefined;
          }
          __reportEntering=true; try{return __reportApply(__reportRun,__reportReceiver,[text]);} finally {__reportEntering=false;}
        }};
      }
      function __evalReportScript(id,text,names) {
        const binding=__reportBindings[id] ??= __newReportBinding();
        __reportFieldBindings=binding.bindings;
        return binding.run(text,names);
      }
      ${scriptHostEnvironment(this.functionId, borrowed ? sessionMethods : Object.keys(methods!), this.parameters, this.#ownerlessLogin ? 'LoginScript' : ownerType, this.transfer, this.initialReturn, !!this.ownerCloseBridge, !!borrowed, !!cancelAggregateLoad, !!nativeEvaluator, !!this.syncRead, this.#ownerlessLogin, !!independent, workspaceReplay, false, !!this.sessionTableCopy)}
      ${borrowedList || this.borrowedHeader ? borrowedInvocationCall : ''}
      ${borrowedList?.sublist && ownerType === 'XF110' ? '__installSublistCall(instance.callFunction);' : ''}
      ${borrowedList ? borrowedListRefer : this.syncRead ? syncReadEnvironment : ''}
      ${scriptDialogEnvironment}
      ${this.#ownerlessLogin ? "Object.defineProperty(globalThis,'session',{value:session,writable:true,configurable:true});" : publishScriptGlobals}
      ${this.ownerCloseBridge && ownerType === 'XF110' && this.batchEditing ? '__showOwnerReceiver(true);' : ''}
      __reportEvaluator=__evalReportScript;
      function __expose(cells,sublist) {
        // Remove the bindings actually exposed, including batch-only overlay names.
        const prior=Object.keys(__cells);
        for(let i=0;i<prior.length;i++) { const key=prior[i]; if(globalThis[key]===__cells[key]) delete globalThis[key]; }
        // XF310 public bindings prefer headers, but physical detail cells stay
        // independent in __scopes even when alias_field names collide.
        __cells=Object.assign(Object.create(null),cells,
          ${JSON.stringify(this.document.functions.find((fn) => fn.id === this.functionId)?.type)}==='XF310' ? __headerCells : {},sublist ? __batchCells : {});
        const next=Object.keys(__cells);
        for(let i=0;i<next.length;i++) globalThis[next[i]]=__cells[next[i]];
      }
      function __setBatchEditing(sublist) {
        __dynamicBatchEditing=sublist;
        ${this.ownerCloseBridge && ownerType === 'XF110' ? '__showOwnerReceiver(sublist);' : ''}
        __expose(__stageCells[sublist ? 'sublist' : 'main'],sublist);
      }
      function __activate(id,entries,sublist,batchScope,initializeAggregateDetail=false) {
        __dynamicBatchEditing=sublist;
        const cells=__scopes[id] ??= Object.create(null);
        const specifications=Object.values(entries);
        for(let i=0;i<specifications.length;i++) {
          const spec=specifications[i], key=spec.alias+'_'+spec.definition.id;
          let cell=cells[key];
          const fresh=!cell;
          const inherited=spec.header && !spec.headerOwner && __headerCells[key] && __headerCells[key]!==cell;
          if (!cell) {
            cell=cells[key]=inherited ? __headerCells[key] : new ScriptField(spec.definition,spec.table,spec.alias,spec.kind,spec.locked,spec.permanent,spec.controls);
            const insertSource=spec.alias+'.'+spec.definition.id;
            const insertChoices=__insertKeyChoices[insertSource];
            if(insertChoices) __initInsertKeyCombo(cell,insertChoices);
            if(__recordKeyTextSources[insertSource]) __weakSetAdd(__recordKeyText,cell);
            // Native byte snapshots must be captured after owner/report flags
            // and the current object have been initialized, not from wire text.
            if (!inherited && !__arrayIncludes(['BYTEA','BINARY','VARBINARY','BLOB','CLOB'],spec.definition.type)) cell.capturePrevious(spec.previous,spec.read ?? true);
          }
          if (spec.report && (!spec.header || spec.headerOwner)) { cell.report=true; cell.primary=spec.reportPrimary; cell.key=spec.reportKey; }
          if (spec.reportColumn) { cell.reportColumn=true; cell.key=spec.reportKey; }
          cell.binaryVisible=!!spec.binaryVisible;
          cell.blobComponent=!!spec.blobComponent;
          cell.implicitTextComponent=!!spec.implicitTextComponent;
          cell.promptCode=!!spec.promptCode;
          cell.successorKey=!!spec.successorKey;
          cell.recordList=!!spec.recordList;
          cell.scopeId=id;
          // A detail row sees the same header object as the parent, including unsaved changes.
          if (initializeAggregateDetail && spec.kind==='detail310') {
            // XF310:1504–1514,7767–7774: reset current value/controls in place;
            // header cells and the previous-value slot are not reinitialized.
            cell.initializeCurrent();
            cell.valueList=null;
            if(!cell.permanent) cell.editable=true;
          } else if ((!spec.header || !__headerCells[key] || spec.headerOwner) &&
              (fresh || spec.read!==undefined || !Object.is(cell.raw,spec.value))) {
            // Batch BC reinitializes its reference environment on every CHECK,
            // but it does not re-select an unchanged native object. Explicit
            // file choices use applyBinaryInputs even when their bytes are equal.
            const native=cell.isBytea() || cell.isBlobType() || cell.isClob();
            const keepBatchNative=!fresh && spec.kind==='batch' && native && Object.is(cell.raw,spec.value);
            // BR binds initialized column sentinels before the result-set read.
            // Virtual fields are not read by the SQL cursor and must keep BR
            // assignments and object identity when physical fields are loaded.
            // Scalar rebinds still call load (including its guarded getter).
            // Active XF200 key combos keep their selected item in load(); a
            // normalized scalar at a phase boundary is not a combo setter.
            // Other scalar inputs and list columns still receive read coercion.
            const keepVirtualRead=spec.definition.virtual && spec.read===true &&
              (native || !fresh && __arrayIncludes(['screen','batch','detail110','detail310'],cell.kind) && cell.ruleAssigned && Object.is(cell.raw,spec.value));
            const initializedNativeColumn=fresh && native && spec.kind==='column' && spec.read===undefined && spec.value===null;
            if(keepVirtualRead) {
              if(fresh) cell.initializeCurrent();
              if(cell.isDetail()) cell.capturePrevious(cell.raw,true);
            } else if(!keepBatchNative) cell.load(spec.value,initializedNativeColumn?false:spec.read ?? fresh);
          }
          // A physical BYTEA snapshot is the same object as its just-loaded
          // current value; capture after load, not from the prior placeholder.
          if(fresh && (cell.isBytea() || cell.isBlobType() || cell.isClob()) && (spec.read ?? true)) cell.capturePrevious(spec.previous,true);
          if (spec.kind==='batch') __batchCells[key]=cell;
          if (spec.headerOwner || (spec.header && !__headerCells[key])) {
            __headerCells[key]=cell;
          }
        }
        const active=Object.values(cells);
        for(let i=0;i<active.length;i++) {
          const cell=active[i];
          if(cell.binaryPendingColumn) {
            cell.binaryValue.setTypeColumn(cell.binaryPendingColumn); cell.binaryPendingColumn=null;
          }
        }
        // Batch phases must not replace the active detail row. SubList:531–543
        // exposes both binding sets for BC/reference/BU/AU/AC, with batch priority.
        if (!batchScope) __stageCells[sublist ? 'sublist' : 'main']=cells;
        // XF110:714–719 uses only its main columns, even when aliases coincide.
        __expose(__stageCells[sublist ? 'sublist' : 'main'],sublist);
      }
      return ((eval)=>(__trustedSource)=>eval(__trustedSource))(eval);
    })`),
        'environment',
      );
      this.ownerCommand = this.unwrap(
        vm.callFunction(factory, vm.undefined, [
          ...bridgeHandles.values(),
          ...(!this.offerLog ? [vm.undefined] : []),
        ]),
        'environment',
      );
    } finally {
      for (const handle of bridgeHandles.values()) handle.dispose();
    }
    this.trustedErrorReader = this.serialize('__readGuestError');
    if (borrowedList) this.deniedFieldReader = this.serialize('__deniedFieldMessage');
    if (this.ownerCloseBridge)
      this.ownerCloseBridge.bindMapWriter(this.serialize('__writeOwnerCloseCode'));
    return vm;
  }

  private controlInput(vm: QuickJSContext, request: QuickJSHandle, args: QuickJSHandle) {
    if (!this.borrowedRules)
      return this.bridgeInput<{ action: string; args: unknown[] }>(vm, request);
    try {
      return {
        action: primitiveGuestString(vm, request),
        args: this.bridgeInput<unknown[]>(vm, args),
      };
    } catch (cause) {
      const error = terminalHostError(cause);
      this.rememberHostFailure(error);
      throw error;
    }
  }

  private bridgeInput<T>(vm: QuickJSContext, request: QuickJSHandle): T {
    try {
      return JSON.parse(primitiveGuestString(vm, request)) as T;
    } catch (error) {
      this.rememberHostFailure(error);
      throw error;
    }
  }

  private stringResult(read: () => QuickJSHandle): string {
    return this.serializeHost(() => {
      const result = read();
      try {
        return primitiveGuestString(this.vm!, result);
      } finally {
        result.dispose();
      }
    });
  }

  /** The only synchronous gateway for host-authored guest work, including
   * binding, field collection, and Map serialization. Rule bodies use run(). */
  private evalOwner(
    text: string,
    label: string,
    turn: HostSerializationTurn | typeof ruleBodyTurn,
  ) {
    const vm = this.context(turn);
    using source = vm.newString(text);
    return this.unwrap(vm.callFunction(this.ownerCommand!, vm.undefined, source), label);
  }

  private serialize(text: string, label = '') {
    return this.serializeHost((turn) => this.evalOwner(text, label, turn));
  }

  private serializeHost<T>(evaluate: (turn: HostSerializationTurn) => T): T {
    this.serializationTurns++;
    try {
      return this.withSynchronousBudget(() =>
        this.projectOffer(() => evaluate(hostSerializationTurn)),
      );
    } catch (error) {
      if (this.syncRead && error instanceof RuleScriptError && !isTerminalHostError(error))
        syncReadProjectionErrors.add(error);
      throw error;
    } finally {
      this.serializationTurns--;
    }
  }

  /** Reject checkpoints before Asyncify can suspend a synchronous VM turn. */
  private withSynchronousBudget<T>(work: () => T): T {
    // The registered sync-read bridge blocks controls before dispatch, as in
    // 6a. Its classifier may still inspect the manual view before getter SQL
    // executes on the disposable projection, never on this connection.
    // Only a real private rule body can take its synchronous native Evaluator
    // helper. Serializers and enclosing legacy preview scopes still prohibit it.
    const ownerBody = this.hasOwnerEvaluator && this.ruleBodyTurns && !this.serializationTurns;
    const endCheckpoints =
      this.syncRead || !this.db || ownerBody ? undefined : beginCheckpointProhibition(this.db);
    this.synchronousTurns++;
    try {
      return work();
    } finally {
      this.synchronousTurns--;
      endCheckpoints?.();
    }
  }

  /** Same synchronous/checkpoint boundary as serialize, but no repeated source
   * compilation. The captured native parser adds no calls to guest-patched JSON.
   * Inputs are only flat literal primitives/arrays: their parse and literal
   * construction semantics agree (no object __proto__ or user toJSON traversal). */
  private callTrusted(fn: QuickJSHandle, argument: QuickJSHandle) {
    return this.serializeHost((turn) => {
      const vm = this.context(turn);
      return this.unwrap(vm.callFunction(fn, vm.undefined, argument), '');
    });
  }

  private compileTrusted(expression: string) {
    const factory = this.serialize(`(__parseTrusted)=>(__payload)=>{
      const __args=__parseTrusted(__payload); return (${expression});
    }`);
    try {
      return this.callTrusted(factory, this.trustedParser!);
    } finally {
      factory.dispose();
    }
  }

  private invokeTrusted(fn: QuickJSHandle, inputs: unknown[]) {
    const argument = this.context().newString(JSON.stringify(inputs));
    try {
      return this.callTrusted(fn, argument);
    } finally {
      argument.dispose();
    }
  }

  private literalInput(input: unknown): boolean {
    const scalar = (value: unknown) =>
      value === null ||
      ['string', 'boolean'].includes(typeof value) ||
      (typeof value === 'number' && Number.isFinite(value));
    return scalar(input) || (Array.isArray(input) && input.every(scalar));
  }

  /** Host-only trusted expression sites, never user script text. Keep all actual
   * component evaluation, not cached state. String results are consumed by
   * stringResult, which holds the serialization boundary through extraction. */
  /** Start a host-owned terminal Map transfer, not a new guest rule turn. */
  retainedReturnExpression(parts: TemplateStringsArray, ...inputs: unknown[]) {
    if (this.ruleBodyTurns || this.pendingHostControls || this.serializationTurns)
      throw terminalHostError(new Error('Retained return transfer requires an idle rule VM.'));
    const previous = this.deadline;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    try {
      return this.trustedExpression(parts, ...inputs);
    } finally {
      this.deadline = previous;
    }
  }

  trustedExpression(parts: TemplateStringsArray, ...inputs: unknown[]) {
    if (!inputs.every((input) => this.literalInput(input)))
      return this.serialize(
        parts.reduce(
          (text, part, i) => text + part + (i < inputs.length ? JSON.stringify(inputs[i]) : ''),
          '',
        ),
      );
    let fn = this.trustedExpressions.get(parts);
    if (!fn) {
      fn = this.compileTrusted(
        parts.reduce(
          (text, part, i) => text + part + (i < inputs.length ? `__args[${i}]` : ''),
          '',
        ),
      );
      this.trustedExpressions.set(parts, fn);
    }
    return this.invokeTrusted(fn, inputs);
  }

  /** Compile immutable binding code, NOT shared mutable definition/cell objects.
   * Each invocation constructs the very same fresh literals and calls activate
   * again; a held previous row's fields/definition keep their own identities. */
  bindListTemplate(
    table: ModelTable,
    scope: RecordValues,
    entries: Record<string, BindingEntry>,
    denied: Record<string, string>,
    fromRead?: boolean,
  ): boolean {
    const owner = this.document.functions.find((fn) => fn.id === this.functionId);
    if (
      !owner ||
      (!['XF100', 'XF110'].includes(owner.type) && owner.type !== 'XF300') ||
      (owner.type === 'XF300'
        ? !owner.details.some((detail) => detail.table === table.id)
        : owner.table !== table.id) ||
      // Editing mode alone does not establish a borrowed detail row or its
      // initialized rule budget. Keep other edit bindings on the ordinary path.
      (this.batchEditing && !this.borrowedBatchReadScopes.has(scope)) ||
      this.batchFieldScopes.has(scope) ||
      this.retainedReadScopes ||
      Object.values(entries).some(
        (entry) =>
          // Native read/construction metadata is not immutable across bindings.
          ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB', 'CLOB'].includes(entry.definition.type) ||
          !this.literalInput(entry.value) ||
          Array.isArray(entry.value) ||
          !this.literalInput(entry.previous) ||
          Array.isArray(entry.previous),
      )
    )
      return false;
    const key = JSON.stringify([
      table.id,
      Object.keys(entries),
      fromRead,
      denied,
      this.batchEditing,
    ]);
    let fn = this.listBindingTemplates.get(key);
    const metadata = JSON.stringify(
      Object.entries(entries).map(([source, entry]) => [
        source,
        Object.fromEntries(
          Object.entries(entry).filter(([name]) => name !== 'value' && name !== 'previous'),
        ),
      ]),
    );
    // S03 may change read/carrier/kind metadata within one source/read-mode
    // family. Replace its code, never accumulate one VM function per row value.
    if (fn && this.listBindingMetadata.get(key) !== metadata) {
      fn.dispose();
      this.listBindingTemplates.delete(key);
      fn = undefined;
    }
    if (!fn) {
      const literal = Object.entries(entries)
        .map(([source, entry], index) => {
          const properties = Object.entries(entry).flatMap(([name, value]) => {
            if (value === undefined) return [];
            const expression =
              name === 'value'
                ? `__args[1][${index}]`
                : name === 'previous'
                  ? `__args[2][${index}]`
                  : JSON.stringify(value);
            return [JSON.stringify(name) + ':' + expression];
          });
          return JSON.stringify(source) + ':{' + properties.join(',') + '}';
        })
        .join(',');
      fn = this.compileTrusted(`(()=>{
        __setDeniedFieldBindings({}); __activate(__args[0],{${literal}},${this.batchEditing},false);
        __setDeniedFieldBindings(${JSON.stringify(denied)});
      })()`);
      this.listBindingTemplates.set(key, fn);
      this.listBindingMetadata.set(key, metadata);
    }
    this.invokeTrusted(fn, [
      this.id(scope),
      Object.values(entries).map((entry) => entry.value),
      Object.values(entries).map((entry) => entry.previous),
    ]).dispose();
    return true;
  }

  private unwrap(result: { error?: QuickJSHandle; value?: QuickJSHandle }, label: string) {
    if (this.retired) {
      (result.error ?? result.value)?.dispose();
      throw retireBorrowedWait;
    }
    const timerPreviewFailure = this.timerPreviewFailure;
    this.timerPreviewFailure = undefined;
    let message: string | undefined;
    let deniedField: string | undefined;
    if (result.error) {
      const handle = result.error;
      // Formatting a guest-thrown object can itself invoke guest accessors.
      // No further guest reads are needed once a host refusal is latched.
      let error: { name?: string; message?: string } = {};
      try {
        if (!this.terminalHostFailure && this.deniedFieldReader) {
          const vm = this.vm!;
          const marked = vm.callFunction(this.deniedFieldReader, vm.undefined, handle);
          if (marked.error) marked.error.dispose();
          else {
            using value = marked.value;
            if (vm.typeof(value) === 'string') deniedField = vm.getString(value);
          }
        }
        if (!this.terminalHostFailure && this.trustedErrorReader)
          error = this.serializeHost(() =>
            readGuestError(this.vm!, this.trustedErrorReader!, handle),
          );
      } finally {
        handle.dispose();
      }
      message = error.message ?? '実行エラー';
      // Retire an escaping engine resource error, not an ordinary guest Error
      // with the same text. Handled QuickJS InternalErrors are recoverable JS
      // exceptions (including finally); they are not sticky host quota signals.
      if (
        error.name === 'InternalError' &&
        (message === 'out of memory' || message === 'stack overflow')
      )
        this.vmFailure ??= message;
    }
    this.vmFailure ??= this.evaluators?.failure ?? undefined;
    if (message !== undefined || this.vmFailure || this.terminalHostFailure) {
      result.value?.dispose();
      // Async interruption can skip all guest catch/finally blocks. Unwind this
      // VM's Evaluators while their SQL points still exist, BEFORE the caller
      // rolls back an ancestor frame. Never retain a half-unwound VM.
      if (this.evaluators?.hasPendingOperations)
        this.vmFailure ??= 'TableEvaluatorの処理を中断しました: ' + message;
      try {
        this.evaluators?.abortPending();
      } catch (cleanupError) {
        this.vmFailure ??= 'TableEvaluatorの保存点の復旧に失敗しました。';
        throw new RuleVMError(this.vmFailure, { cause: cleanupError });
      }
      // Preserve actual host origin even if guest code swallowed/replaced the
      // Error. Ordinary same-text guest Errors remain RuleScriptError below.
      if (this.terminalHostFailure) throw this.terminalHostFailure;
      if (this.vmFailure) throw new RuleVMError(this.vmFailure);
      if (timerPreviewFailure && message === timerPreviewFailure.message)
        throw new StorageError((label ? label + ': ' : '') + message, 422);
      if (deniedField && this.scopedFieldDenials.has(deniedField))
        throw new RuleFieldReadRefusal(deniedField, 422);
      throw new RuleScriptError(
        'ルールの実行を取り消しました: ' + (label ? label + ': ' : '') + message,
        422,
      );
    }
    return result.value!;
  }

  private id(scope: RecordValues) {
    let id = this.ids.get(scope);
    if (id === undefined) {
      id = ++this.nextId;
      this.ids.set(scope, id);
    }
    return id;
  }

  /** Select the XF300 detail-tab compiled-script namespace without replacing its VM. */
  setDynamicTab(tab: string | null) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.dynamicTab = tab;
  }

  /** During an explicit reread, match existing DB rows without serializing guest objects.
   * New/deleted rows and ordinary creation keep independent identities. */
  retainReadScopes(entries: { table: ModelTable; scope: RecordValues }[]) {
    const previous = this.retainedReadScopes;
    this.retainedReadScopes = new Map(
      entries.flatMap(({ table, scope }) => {
        const key = this.readScopeKey(
          table,
          Object.fromEntries(
            table.fields.map((field) => [field.id, scope[table.id + '.' + field.id] ?? null]),
          ),
        );
        return key === undefined ? [] : [[key, this.id(scope)] as const];
      }),
    );
    return () => {
      this.retainedReadScopes = previous;
    };
  }

  /** Identify a reread before BR exposes initialized (not fetched) field values. */
  retainReadScope(table: ModelTable, values: RecordValues, scope: RecordValues) {
    if (!this.retainedReadScopes || this.ids.has(scope)) return;
    const key = this.readScopeKey(table, values);
    const retained = key === undefined ? undefined : this.retainedReadScopes.get(key);
    if (retained !== undefined) this.ids.set(scope, retained);
  }

  private readScopeKey(table: ModelTable, values: RecordValues) {
    const keys = primaryKey(table);
    if (!keys.length || keys.some((key) => values[key] == null)) return;
    return JSON.stringify([table.id, keys.map((key) => values[key])]);
  }

  /** SubList requests reread selected rows, but reuse each row's editing fields for
   * this function's lifetime, independently of the main-list binding namespace. */
  initializeBatchRead(table: ModelTable, values: RecordValues, scope: RecordValues) {
    if (this.borrowedList?.sublist) this.borrowedBatchReadScopes.add(scope);
    const key = this.readScopeKey(table, values);
    if (key !== undefined) {
      const retained = this.batchReadScopes.get(key);
      if (retained !== undefined) this.ids.set(scope, retained);
      else this.batchReadScopes.set(key, this.id(scope));
    }
    this.initialize(table, values, scope, values);
    // XF110_SubList:1251–1258,6608–6614 resets choices/editability before BU,
    // then snapshots physical values. Keep object references and custom properties.
    this.trustedExpression`(()=>{
      for (const cell of Object.values(__scopes[${this.id(scope)}] ?? {})) {
        cell.setEditable(true); cell.valueList=null;
      }
    })()`.dispose();
  }

  /** Retire heavy guest indexes, not the row-keyed host state contract. Offered
   * rows keep a compact host snapshot; globals/closures still hold actual guest
   * objects. Skipped/query scopes have no later offered-row lookup owner. */
  releaseListReadScope(scope: RecordValues, offered = true, displayValues?: RecordValues) {
    const id = this.ids.get(scope);
    if (!this.vm || id === undefined || this.vmFailure) return;
    if (offered) {
      const snapshot = {
        states: JSON.stringify(this.states(scope, true)),
        displayValues: structuredClone(displayValues ?? this.binaryDisplayValues(scope)),
      };
      const slot = this.retiredListReads.get(scope) ?? {};
      slot.snapshot = snapshot;
      this.retiredListReads.set(scope, slot);
    } else {
      const slot = this.retiredListReads.get(scope);
      if (slot) slot.snapshot = undefined;
    }
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const discarded = offered ? [] : Object.values(this.nativeColumnSnapshots.get(scope) ?? {});
    this.serialize(
      `delete __scopes[${id}];` +
        (discarded.length
          ? `{
             const refs=${JSON.stringify(discarded)};
             for(let i=0;i<refs.length;i++) {
               const id=__wireRefId(refs[i]);
               if(id!==undefined && !__wireHas(__transferObjects,id)) __wireDelete(__objects,id);
             }
           }`
          : ''),
    ).dispose();
    this.scopeTables.delete(id);
    this.aggregateCandidateScopes.delete(id);
  }

  /** A validated main-list subset with no per-row observer. Column toJSON keeps
   * raw current/old text; only the reply uses the native NULL/ASCII-trim rules.
   * Do not use for native objects, virtuals, references, filters or live editors.
   * The caller restores the final active guest row once after the complete read. */
  plainListReadPlan(table: ModelTable, fn: ModelFunction) {
    if (
      this.closed ||
      this.vmFailure ||
      this.scriptObserved ||
      this.batchEditing ||
      this.batchScope ||
      this.retainedReadScopes ||
      this.functionId !== fn.id ||
      fn.table !== table.id ||
      !['XF100', 'XF110'].includes(fn.type) ||
      this.document.functions.find((owner) => owner.id === this.functionId)?.type !== fn.type ||
      this.document.scripts.length ||
      fn.scripts.length ||
      table.scripts.length ||
      table.references.length ||
      fn.filters.length ||
      table.fields.some(
        (field) =>
          field.virtual ||
          ![
            'CHAR',
            'VARCHAR',
            'LONG VARCHAR',
            'SMALLINT',
            'INTEGER',
            'BIGINT',
            'DECIMAL',
            'NUMERIC',
            'REAL',
            'DOUBLE',
            'DATE',
            'TIME',
            'TIMESTAMP',
            'BOOLEAN',
          ].includes(field.type),
      )
    )
      return;
    const fields = table.fields.map((field) => ({
      id: field.id,
      source: table.id + '.' + field.id,
      binding: table.id + '_' + field.id,
      nullReply: ['INTEGER', 'SMALLINT', 'BIGINT'].includes(field.type)
        ? '0'
        : ['DECIMAL', 'NUMERIC', 'REAL', 'DOUBLE'].includes(field.type)
          ? '0.0'
          : '',
      numeric: ['INTEGER', 'SMALLINT', 'BIGINT', 'DECIMAL', 'NUMERIC', 'REAL', 'DOUBLE'].includes(
        field.type,
      ),
    }));
    return (
      input: RecordValues,
    ): Pick<AppRecord, 'values' | 'fieldStates' | 'replyValues' | 'replyReadNulls'> => {
      const values: RecordValues = {},
        replyValues: RecordValues = {};
      const fieldStates: Record<string, AppFieldState> = {},
        replyReadNulls: string[] = [];
      for (const field of fields) {
        const raw = input[field.id] ?? null;
        values[field.source] = raw;
        // ScriptField.columnReplyValue: nonempty numeric DB text stays exact;
        // literal columns use Java String.trim, not Unicode whitespace removal.
        replyValues[field.source] =
          raw === null || raw === ''
            ? field.nullReply
            : field.numeric
              ? raw
              : // eslint-disable-next-line no-control-regex -- Java String.trim(), not Unicode trim.
                raw.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
        if (raw === null) replyReadNulls.push(field.source);
        fieldStates[field.source] = {
          color: 'black',
          enabled: true,
          editable: false,
          error: '',
          warning: '',
          invalid: false,
          valueList: [],
        };
      }
      // Capture immutable row data now, not mutable DTOs supplied to callers.
      // Build full origin-aware state only if a late host lookup actually asks.
      const rawSnapshot = { ...values },
        replySnapshot = { ...replyValues };
      this.retiredListReads.set(values, {
        snapshot: {
          states: () =>
            Object.fromEntries(
              fields.map((field) => [
                field.binding,
                {
                  value: rawSnapshot[field.source]!,
                  oldValue: rawSnapshot[field.source]!,
                  replyValue: replySnapshot[field.source]!,
                  columnOrigin: 'read',
                  ruleAssigned: false,
                  error: '',
                  invalid: false,
                  warning: '',
                  editable: false,
                  enabled: true,
                  color: 'black',
                  valueList: [],
                  valueListBackingText: null,
                },
              ]),
            ),
          displayValues: {},
        },
      });
      return { values, fieldStates, replyValues, replyReadNulls };
    };
  }

  /** Only after the selection owner invalidated all old offers (never a more
   * block). Host-only native roots no longer address an offer. Published aliases
   * stay strong for cross-VM callers; guest-held unpublished objects stay alive
   * naturally and __reference re-registers their original ID when later passed. */
  releasePrivateListColumns() {
    if (!this.vm || this.vmFailure) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(
      `__wireMapItems(__objects,(_value,id)=>{if(!__wireHas(__transferObjects,id)) __wireDelete(__objects,id);});`,
    ).dispose();
  }

  /** Retain a row's bindings when host code replaces its values object. */
  transferScope(before: RecordValues, after: RecordValues) {
    const id = this.id(before);
    this.ids.set(after, id);
    const retired = this.retiredListReads.get(before);
    if (retired) this.retiredListReads.set(after, retired);
    else this.retiredListReads.delete(after);
    if (this.headerScope && this.id(this.headerScope) === id) this.headerScope = after;
    if (this.activeDetailScope && this.id(this.activeDetailScope) === id)
      this.activeDetailScope = after;
  }

  initialize(
    table: ModelTable,
    values: RecordValues,
    scope: RecordValues,
    previous?: RecordValues,
    previousScope?: RecordValues,
  ) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    // The API budget belongs to a row's rule evaluation, not the lifetime of a listing.
    this.operations = 0;
    // fromRead preserves snapshot/value conversion, but this binds the whole scope,
    // including unread references. Only markColumnRead resets physical-read colors.
    this.bind(table, values, scope, previous, true);
    // BR may have bound empty fields before the DB read. Only the DB load resets their old value.
    const snapshot =
      previousScope ??
      (previous
        ? Object.fromEntries(
            table.fields
              .filter((field) => !field.virtual)
              .map((field) => [table.id + '.' + field.id, previous[field.id] ?? null]),
          )
        : undefined);
    if (snapshot) this.setOld(scope, snapshot, true);
  }

  private bind(
    table: ModelTable,
    values: RecordValues,
    scope: RecordValues,
    previous?: RecordValues,
    fromRead?: boolean,
  ) {
    this.activeScriptScope = scope;
    this.retainReadScope(table, values, scope);
    const retired = this.retiredListReads.get(scope);
    if (retired) retired.snapshot = undefined;
    const initializeAggregateDetail = this.aggregateDetailReadInitialization === scope;
    if (initializeAggregateDetail) this.aggregateDetailReadInitialization = undefined;
    const owner = this.document.functions.find((fn) => fn.id === this.functionId);
    const headerTable =
      owner && ['XF310', 'XF390'].includes(owner.type)
        ? this.document.tables.find((item) => item.id === owner.table)
        : undefined;
    const scopeId = this.id(scope);
    if (owner?.type === 'XF390') {
      this.reportBinding = scopeId;
      this.dynamicTab = this.reportDetailScopes.has(scope) ? String(scopeId) : null;
    } else if (!this.borrowedHeader && owner?.type === 'XF300' && table.id === owner.table) {
      this.dynamicTab = null;
    }
    const header300 = this.borrowedHeader && owner?.type === 'XF300' ? owner : undefined;
    const header300Phase = !!header300 && this.dynamicTab === null;
    const header300Table =
      header300 && this.document.tables.find((item) => item.id === header300.table);
    const reportDetail = owner?.type === 'XF390' && this.reportDetailScopes.has(scope);
    const scopeTable = owner?.type === 'XF310' ? (this.scopeTables.get(scopeId) ?? table) : table;
    if (header300) {
      this.scopeTables.set(scopeId, table);
      if (header300Phase && table.id === header300.table) this.headerScope = scope;
    }
    if (owner?.type === 'XF310') {
      this.scopeTables.set(scopeId, scopeTable);
      if (!this.aggregateCandidateScopes.has(scopeId)) {
        if (scopeTable.id === owner.table) this.headerScope = scope;
        else if (owner.details.some((detail) => detail.table === scopeTable.id))
          this.activeDetailScope = scope;
      }
    }
    const isBatchScope = owner?.type === 'XF110' && this.batchFieldScopes.has(scope);
    const [deniedFields, fields] = this.listReadView(
      this.db,
      (db) =>
        [
          runtimeDeniedFieldBindings(
            db,
            this.document,
            scopeTable,
            ...((headerTable ?? header300Table) ? [(headerTable ?? header300Table)!] : []),
          ),
          runtimeTableFields(db, this.document, table),
        ] as const,
    );
    if (this.borrowedList) this.scopedFieldDenials = new Set(Object.values(deniedFields));
    const entries = Object.fromEntries(
      Object.entries({
        ...scope,
        ...Object.fromEntries(
          fields.map((field) => {
            const source = table.id + '.' + field.id;
            // Header AS must not replace a colliding physical detail column.
            return [
              source,
              scopeTable.id !== table.id && sourceField(this.document, scopeTable, source)
                ? (scope[source] ?? null)
                : (values[field.id] ?? null),
            ];
          }),
        ),
      }).flatMap(([source, value]) => {
        const separator = source.indexOf('.');
        if (separator < 0 || Object.hasOwn(deniedFields, source.replace('.', '_'))) return [];
        const alias = source.slice(0, separator),
          fieldId = source.slice(separator + 1);
        // Physical owner resolution is separate from XF310's header-priority
        // public binding overlay (:1028–1035 vs :1369–1376,1517–1560).
        const headerField = headerTable && sourceField(this.document, headerTable, source);
        const localField =
          reportDetail && !this.isReportReadSource(scope, source)
            ? undefined
            : sourceField(this.document, scopeTable, source);
        const isHeader =
          (!!headerField && (!localField || (scopeTable.id === owner?.table && !reportDetail))) ||
          (header300 && header300Table
            ? !!sourceField(this.document, header300Table, source) &&
              (header300Phase || !localField)
            : owner?.type === 'XF300' && alias === owner.table);
        const resolved =
          localField ||
          headerField ||
          (header300Table && sourceField(this.document, header300Table, source));
        const target = resolved?.table ?? this.document.tables.find((item) => item.id === alias);
        const definition = resolved?.field ?? target?.fields.find((field) => field.id === fieldId);
        if (!definition || !target) return [];
        return [
          [
            source,
            {
              definition,
              table: target.id,
              alias,
              report: owner?.type === 'XF290' || (owner?.type === 'XF390' && isHeader),
              reportColumn: reportDetail && !isHeader,
              reportPrimary:
                ['XF290', 'XF390'].includes(owner?.type ?? '') &&
                target.id === scopeTable.id &&
                alias === scopeTable.id,
              reportKey:
                !!owner &&
                ['XF290', 'XF390'].includes(owner.type) &&
                alias === scopeTable.id &&
                (reportDetail
                  ? (this.reportDetailKeys.get(scope) ?? primaryKey(scopeTable))
                  : owner.type === 'XF390'
                    ? scopeTable.id === owner.table
                      ? owner.headerKeys.length
                        ? owner.headerKeys
                        : primaryKey(scopeTable)
                      : primaryKey(scopeTable)
                    : owner.attributes.KeyFields
                      ? owner.attributes.KeyFields.split(';').map((key) => key.trim())
                      : primaryKey(scopeTable)
                ).includes(fieldId),
              kind:
                reportDetail && !isHeader
                  ? 'column'
                  : ['XF290', 'XF390'].includes(owner?.type ?? '')
                    ? 'static-header'
                    : isBatchScope
                      ? 'batch'
                      : owner?.type === 'XF100' || (owner?.type === 'XF110' && !this.batchEditing)
                        ? 'column'
                        : owner?.type === 'XF110'
                          ? 'detail110'
                          : owner?.type === 'XF300'
                            ? (
                                header300
                                  ? isHeader
                                  : table.id === owner.table || alias === owner.table
                              )
                              ? 'static-header'
                              : 'column'
                            : owner?.type === 'XF310' && !isHeader
                              ? 'detail310'
                              : 'screen',
              controls:
                owner?.type === 'XF110' && this.batchEditing && !isBatchScope
                  ? 'detail110'
                  : undefined,
              // XF200's implicit script/key fields use a different constructor
              // (XFTextField), even when the declared field is merely HIDDEN.
              blobComponent:
                owner?.type === 'XF200' && owner.fields.some((field) => field.source === source),
              implicitTextComponent:
                owner?.type === 'XF200' && !owner.fields.some((field) => field.source === source),
              promptCode:
                owner?.type === 'XF200' &&
                owner.fields.some(
                  (field) => field.source === source && field.options.includes('PROMPT_CALL('),
                ),
              successorKey:
                owner?.type === 'XF200' &&
                !!owner.attributes.FunctionAfterInsert &&
                functionKeyFields(owner, scopeTable).includes(fieldId),
              recordList:
                owner?.type === 'XF200' &&
                !!resolved?.reference &&
                owner.fields.some(
                  (field) => field.source === source && field.options.includes('PROMPT_LIST'),
                ),
              binaryVisible: (() => {
                if (!owner) return false;
                if (['XF290', 'XF390'].includes(owner.type) && isHeader) return true;
                const items = isBatchScope
                  ? batchFields(this.document, owner)
                  : owner.type === 'XF100' || (owner.type === 'XF110' && !this.batchEditing)
                    ? owner.columns
                    : ['XF300', 'XF310', 'XF390'].includes(owner.type) && !isHeader
                      ? owner.details.flatMap((detail) =>
                          detail.table === scopeTable.id ? detail.columns : [],
                        )
                      : owner.type === 'XF110' && this.batchEditing
                        ? owner.columns
                        : owner.fields;
                return items.some(
                  (item) =>
                    item.source === source &&
                    item.visible &&
                    !/(?:^|,)HIDDEN(?:,|$)/.test(item.options),
                );
              })(),
              header: isHeader,
              headerOwner:
                isHeader &&
                (header300 ? header300Phase : scopeTable.id === owner?.table && !reportDetail),
              value,
              // Binding a nullable reference placeholder is not a result-set
              // read. A successful lookup explicitly marks the physical read;
              // a miss must retain the initialized NULL, not a BYTEA wrapper.
              read:
                fromRead &&
                resolved?.reference &&
                value === null &&
                ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB', 'CLOB'].includes(definition.type)
                  ? false
                  : fromRead,
              locked: (() => {
                const fn = this.document.functions.find((fn) => fn.id === this.functionId);
                if (isBatchScope && fn) {
                  const field = batchFields(this.document, fn).find(
                    (field) => field.source === source,
                  );
                  return !field || !batchFieldEditable(this.document, fn, field);
                }
                if (fn?.type === 'XF110' && this.batchEditing) {
                  const column = fn.columns.find((column) => column.source === source);
                  return !column || !batchColumnEditable(this.document, table, fn, column);
                }
                if (fn?.type !== 'XF310') return false;
                if (isHeader) return definition.attributes.NoUpdate === 'T';
                const options =
                  fn.details
                    .find((detail) => detail.table === scopeTable.id)
                    ?.columns.find((item) => item.source === source)?.options ?? '';
                const prompt = /(?:^|,)PROMPT_LIST(?:,|$)|(?:^|,)PROMPT_CALL\(/.test(options);
                return (
                  (target.id === scopeTable.id &&
                    alias === scopeTable.id &&
                    (primaryKey(scopeTable).includes(fieldId) || !!autoNumberId(definition))) ||
                  ((target.id !== scopeTable.id ||
                    alias !== scopeTable.id ||
                    !!resolved?.reference) &&
                    !prompt)
                );
              })(),
              permanent: (() => {
                const fn = this.document.functions.find((fn) => fn.id === this.functionId);
                if (isBatchScope && fn) {
                  const field = batchFields(this.document, fn).find(
                    (field) => field.source === source,
                  );
                  return !field || !batchFieldEditable(this.document, fn, field);
                }
                if (fn?.type === 'XF110' && this.batchEditing) {
                  const column = fn.columns.find((column) => column.source === source);
                  return !column || !batchColumnEditable(this.document, table, fn, column);
                }
                if (fn?.type !== 'XF310') return false;
                if (isHeader) return definition.attributes.NoUpdate === 'T';
                const options =
                  fn.details
                    .find((detail) => detail.table === scopeTable.id)
                    ?.columns.find((item) => item.source === source)?.options ?? '';
                return (
                  (target.id === scopeTable.id &&
                    alias === scopeTable.id &&
                    (primaryKey(scopeTable).includes(fieldId) || !!autoNumberId(definition))) ||
                  ((target.id !== scopeTable.id ||
                    alias !== scopeTable.id ||
                    !!resolved?.reference) &&
                    !/(?:^|,)PROMPT_LIST(?:,|$)|(?:^|,)PROMPT_CALL\(/.test(options))
                );
              })(),
              previous:
                alias === scopeTable.id && scopeTable.id === table.id && previous
                  ? (previous[fieldId] ?? null)
                  : value,
            },
          ],
        ];
      }),
    );
    if (!this.bindListTemplate(table, scope, entries, deniedFields, fromRead))
      this.serialize(
        `__setDeniedFieldBindings({}); __activate(${this.id(scope)},${JSON.stringify(entries)},${this.batchEditing},${isBatchScope}${initializeAggregateDetail ? ',true' : ''}); __setDeniedFieldBindings(${JSON.stringify(deniedFields)})`,
      ).dispose();
  }

  /** XF300:1578–1583/5341: initialize the same column objects before each row BR.
   * Loading unread NULL placeholders must not leave the previous read/set origin. */
  initializeHeaderReadColumns(table: ModelTable, scope: RecordValues) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.operations = 0;
    this.bind(table, Object.fromEntries(table.fields.map((field) => [field.id, null])), scope);
    this
      .trustedExpression`(()=>{for (const cell of Object.values(__scopes[${this.id(scope)}] ?? {})) {
      if (cell.kind === 'column') {
        cell.raw=null; cell.columnOrigin='initialize'; cell.ruleAssigned=false; cell.floatRead=false;
        if(cell.isClob())cell.clobCurrent=null;
        if(cell.isBytea() || cell.isBlobType()) cell.binaryValue=null;
      }
    }})()`.dispose();
  }

  /** Reset current cells to their typed null sentinel, preserving old values and controls. */
  initializeCurrentNulls(scope: RecordValues, sources: string[]) {
    if (!sources.length) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const text = this.stringResult(() =>
      this.serialize(`__hostWireJSON(Object.fromEntries(${JSON.stringify(sources)}.map(source => {
      const cell=__scopes[${this.id(scope)}]?.[source.replace('.','_')];
      if (!cell) return [source,null];
      cell.initializeCurrent();
      return [source,cell.raw==null ? null : __transportText(cell.raw)];
    })))`),
    );
    Object.assign(scope, JSON.parse(text) as RecordValues);
  }

  /** New rows start with the type's null sentinel, not a snapshot of input supplied for creation. */
  initializeOldForCreate(scope: RecordValues, table: ModelTable) {
    this.setOld(
      scope,
      Object.fromEntries(table.fields.map((field) => [table.id + '.' + field.id, null])),
      false,
      true,
    );
  }

  /** Capture DB values before AR scripts, never the latest phase's computed value. */
  captureOld(scope: RecordValues, sources: string[], readNative = true) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    // Detail references are physical reads, even when SQL NULL equals the last
    // explicit assignment. Keep identity/control state but reset the value origin.
    this.serialize(`{
      const pairs=Object.entries(${JSON.stringify(Object.fromEntries(sources.map((source) => [source, scope[source] ?? null])))});
      for(let i=0;i<pairs.length;i++) {
        const source=pairs[i][0], value=pairs[i][1];
        const cell=__scopes[${this.id(scope)}]?.[source.replace('.','_')];
        if(cell && !cell.definition.virtual && ((cell.isBytea() || cell.isBlobType() || cell.isClob()) ? ${JSON.stringify(readNative)} : cell.isDetail())) cell.load(value,true);
      }
    }`).dispose();
    this.setOld(
      scope,
      Object.fromEntries(sources.map((source) => [source, scope[source] ?? null])),
      true,
    );
  }

  /** An explicit input is a setter, even if its raw NULL equals the loaded DB NULL. */
  markDetailInputs(scope: RecordValues, sources: string[]) {
    if (!sources.length) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`for (const [source,value] of Object.entries(${JSON.stringify(Object.fromEntries(sources.map((source) => [source, scope[source] ?? null])))})) {
      const cell=__scopes[${this.id(scope)}]?.[source.replace('.','_')];
      if(cell?.isDetail() && cell.isClob() && cell.isEditable() && cell.isEnabled() && !cell.isNoUpdate()) cell.setValue(value);
      else if(cell?.isBytea() || cell?.isBlobType()) cell.load(value,false);
      else if(cell?.isDetail()) cell.columnOrigin='set';
    }`).dispose();
  }

  /** Retained XF200 only: configure before the first binding of the fields. */
  configureInsertKeyChoices(choices: Record<string, InsertKeySelector>, textKeys: string[]) {
    if (!Object.keys(choices).length && !textKeys.length) return;
    const textSources = Object.fromEntries(textKeys.map((source) => [source, true]));
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this
      .trustedExpression`(__insertKeyChoices=${choices},__recordKeyTextSources=${textSources})`.dispose();
  }

  /** XF200.fetchTableRecord explicitly assigns arguments before BR and
   * primary result-set values before AR. No other rule bind is a setter. */
  loadInsertKeyChoices(
    table: ModelTable,
    values: RecordValues,
    scope: RecordValues,
    sources: ReadonlySet<string>,
    from: 'parameters' | 'resultSet',
  ): RecordValues {
    const fields = table.fields.filter(
      (field) =>
        sources.has(table.id + '.' + field.id) && (from === 'parameters' || !field.virtual),
    );
    if (!fields.length) return values;
    if (from === 'parameters') {
      this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
      this.bind(table, values, scope);
    }
    const assigned = this.applyInsertKeyChoices(
      scope,
      Object.fromEntries(fields.map(({ id }) => [table.id + '.' + id, values[id] ?? null])),
      from === 'parameters' ? 'argument' : 'resultSet',
    );
    return {
      ...values,
      ...Object.fromEntries(
        fields.flatMap(({ id }) => {
          const source = table.id + '.' + id;
          return Object.hasOwn(assigned, source) ? [[id, assigned[source]!]] : [];
        }),
      ),
    };
  }

  applyInsertKeyChoices(
    scope: RecordValues,
    values: RecordValues,
    origin: 'selection' | 'assignment' | 'argument' | 'resultSet' | 'default' | 'internal',
    items: Record<string, number> = {},
  ): RecordValues {
    const entries = Object.entries(values).map(([source, value]) => [
      source,
      source.replace('.', '_'),
      value,
      items[source] ?? -1,
    ]);
    if (!entries.length) return {};
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const selected = this.stringResult(
      () => this.trustedExpression`(()=> {
      const cells=__scopes[${this.id(scope)}], entries=${entries}, values=Object.create(null);
      const origin=${origin};
      for(let i=0;i<entries.length;i++) {
        const entry=entries[i], cell=cells?.[entry[1]];
        const combo=cell && __weakMapGet(__insertKeyCombos,cell);
        if(!combo) {
          if(cell && __activeRecordKeyText(cell)) {
            const value=entry[2];
            if(origin!=='selection' || value===cell.raw || !cell.valueList?.length || __arrayIncludes(cell.valueList,value))
              values[entry[0]]=cell.raw=origin==='selection' ? value : cell.detailTrim(value ?? '');
          }
          continue;
        }
        if(origin==='default')__resetInsertKeyCombo(cell,combo);
        else if(origin==='selection') {
          if(entry[3]>=0)__selectInsertKeyCombo(cell,combo,entry[2],entry[3]);
          else if(combo.kind==='choice')__assignInsertKeyCombo(cell,combo,entry[2]);
          else __selectInsertKeyCombo(cell,combo,entry[2],entry[3]);
        }
        else {
          const value=origin==='internal' ? combo.selected?.code ?? ''
            : origin==='argument' && entry[2]===null ? cell.getNullValue() : entry[2];
          if(!__assignInsertKeyCombo(cell,combo,value,origin==='resultSet')) cell.raw=entry[2];
        }
        if(origin==='resultSet')cell.ruleAssigned=false;
        values[entry[0]]=cell.raw;
      }
      return __hostWireJSON(values);
    })()`,
    );
    const assigned = JSON.parse(selected) as RecordValues;
    Object.assign(scope, assigned);
    return assigned;
  }

  /** Indices in the fixed list offered to the browser (blank is -1). */
  recordChoiceItems(scope: RecordValues, sources: string[]): Record<string, number> {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(
      this.stringResult(
        () => this.trustedExpression`(()=> {
      const cells=__scopes[${this.id(scope)}], sources=${sources}, result=Object.create(null);
      for(let i=0;i<sources.length;i++) {
        const source=sources[i], cell=cells?.[source.replace('.','_')];
        const combo=cell && __weakMapGet(__insertKeyCombos,cell);
        const index=combo ? __arrayFindIndex(combo.items,item=>item===combo.selected) : -1;
        result[source]=index<0 ? -1 : index-__recordChoiceOffset(combo);
      }
      return __hostWireJSON(result);
    })()`,
      ),
    );
  }

  insertKeyChoiceCodes(scope: RecordValues): RecordValues {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(
      this.stringResult(
        () => this.trustedExpression`(()=> {
      const cells=__scopes[${this.id(scope)}], result=Object.create(null);
      const sources=Object.keys(__insertKeyChoices);
      for(let i=0;i<sources.length;i++) {
        const source=sources[i],cell=cells?.[source.replace('.','_')];
        const combo=cell && __weakMapGet(__insertKeyCombos,cell);
        result[source]=combo?.selected?.code ?? null;
      }
      const text=Object.keys(__recordKeyTextSources);
      for(let i=0;i<text.length;i++) {
        const source=text[i],cell=cells?.[source.replace('.','_')];
        if(cell && __activeRecordKeyText(cell))result[source]=cell.raw ?? '';
      }
      return __hostWireJSON(result);
    })()`,
      ),
    );
  }

  /** A chooser is a new native object even when its bytes equal the prior value. */
  applyBinaryInputs(scope: RecordValues, sources: string[]) {
    if (!sources.length) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`for (const [source,value] of Object.entries(${JSON.stringify(Object.fromEntries(sources.map((source) => [source, scope[source] ?? null])))})) {
      const cell=__scopes[${this.id(scope)}]?.[source.replace('.','_')];
      if(cell?.isBytea() || cell?.isBlobType()) cell.load(value,false);
    }`).dispose();
  }

  /** Mark physical loads separately from rule assignments, without changing raw DB NULLs. */
  markColumnRead(scope: RecordValues, sources: string[], colorSources = sources) {
    if (!this.vm) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    // The caller selects which readers ran: primary/XF110/XF300 readers include
    // virtual colors, but XF100 reference readers require result-set membership.
    // Keep color resets separate from S03's physical-value origin/null semantics.
    this.trustedExpression`(()=>{
      const colors=${colorSources}, reads=${sources}, cells=__scopes[${this.id(scope)}];
      for(let i=0;i<colors.length;i++) {
        const cell=cells?.[colors[i].replace('.','_')];
        if(cell?.kind==='column') cell.setColor('black');
      }
      for(let i=0;i<reads.length;i++) {
        const cell=cells?.[reads[i].replace('.','_')];
        if(cell?.kind==='column') cell.columnOrigin='read';
      }
    })()`.dispose();
  }

  /** After the native read/reference scripts, connect visible BYTEA fields to the
   * same retained companion objects. List/print columns differ from editable
   * detail columns and report headers; never synthesize a file or BLOB here. */
  setupByteaTypes(scope: RecordValues) {
    if (!this.vm) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const ownerFunction = this.document.functions.find((fn) => fn.id === this.functionId);
    const owner = ownerFunction?.type ?? '';
    const ownerTable =
      ownerFunction && this.document.tables.find((table) => table.id === ownerFunction.table);
    const fieldSources =
      owner === 'XF200' && ownerFunction && ownerTable
        ? nativeXf200FieldSources(this.document, ownerFunction, ownerTable)
        : [];
    const text = this.stringResult(
      () => this.trustedExpression`__hostWireJSON((()=>{
      const cells=__scopes[${this.id(scope)}] ?? {}, fields=Object.values(cells), changed={}, fieldSources=${fieldSources};
      for(let i=0;i<fields.length;i++) {
        const field=fields[i];
        if(field.definition.type!=='BYTEA' || !field.definition.attributes?.ByteaTypeField) continue;
        if(!field.binaryVisible && field.kind!=='detail110' && !field.report) continue;
        let typeSource;
        for(let j=0;j<fieldSources.length;j++) {
          const source=fieldSources[j];
          if(source.slice(source.lastIndexOf('.')+1)===field.definition.attributes.ByteaTypeField) { typeSource=source; break; }
        }
        let type;
        if(${owner === 'XF200'}) type=typeSource ? cells[typeSource.replace('.','_')] : undefined;
        else for(let j=0;j<fields.length;j++) if(fields[j].definition.id===field.definition.attributes.ByteaTypeField) { type=fields[j]; break; }
        if(!type) continue;
        const value=type.getValue();
        if(value==null) throw Error('BYTEA型項目がNULLです。');
        if(field.report) {
          field.setValue('<'+String(value)+'>');
          changed[field.alias+'.'+field.definition.id]=field.raw;
        } else if(field.kind==='column') {
          if(!__isXFByteArray(field.binaryValue)) throw Error('BYTEA列値がありません。');
          if(${owner}==='XF110') field.binaryValue.setTypeColumn(type);
          else field.binaryValue.setType(String(value));
        } else if(field.isDetail()) {
          if(!__isXFByteArray(field.binaryValue)) throw Error('BYTEA明細値がありません。');
          field.binaryValue.setTypeColumn(type);
        } else {
          field.binaryTypeField=type;
          if(String(value)!=='') field.binaryType=String(value);
        }
      }
      return changed;
    })())`,
    );
    Object.assign(scope, JSON.parse(text) as RecordValues);
  }

  /** Snapshot each list row's actual BYTEA column object before the next row or
   * relist can replace it. The references stay inside the retained VM graph. */
  captureNativeColumnObjects(scope: RecordValues) {
    if (
      !this.vm ||
      !this.document.tables.some((table) => table.fields.some((field) => field.type === 'BYTEA'))
    )
      return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const text = this.stringResult(
      () =>
        this
          .trustedExpression`__hostWireJSON(Object.fromEntries(Object.values(__scopes[${this.id(scope)}] ?? {}).filter(cell=>cell.kind==='column' && cell.isBytea() && __isXFByteArray(cell.binaryValue)).map(cell=>[cell.alias+'.'+cell.definition.id,__reference(cell.binaryValue,true)])))`,
    );
    this.nativeColumnSnapshots.set(scope, JSON.parse(text) as MapTransferRoots);
  }
  nativeColumnObjects(scope: RecordValues) {
    return this.nativeColumnSnapshots.get(scope) ?? {};
  }

  insertKeyComponentReturnValues(scope: RecordValues, sources: string[]) {
    if (!this.vm || !sources.length) return { values: {}, roots: {} };
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const text = this.stringResult(
      () =>
        this.trustedExpression`__hostWireJSON(Object.fromEntries(${sources}.map(source=>{
          const cell=__scopes[${this.id(scope)}]?.[source.replace('.','_')];
          if(!cell)return [source,{value:null,root:null}];
          const value=cell.getValue();
          if(cell.isBytea()) {
            if(value==null)return [source,{value:null,root:null}];
            if(__isNativeByteArray(value))return [source,{value:{$xteaBytes:__bytesToWire(value)},root:__reference(value,true)}];
            if(typeof value==='string')return [source,{value,root:null}];
            return [source,{value:{},root:__reference(value,true)}];
          }
          if(value!=null && typeof value!=='string')throw Error('BINARY項目のBlobを文字列に変換できません。');
          return [source,{value:value==null?null:value,root:null}];
        })))`,
    );
    const captured = JSON.parse(text) as Record<string, { value: unknown; root: unknown }>;
    const values: ScriptParameters = Object.create(null);
    const roots: MapTransferRoots = Object.create(null);
    for (const source of sources) {
      const entry = captured[source];
      if (!entry) continue;
      values[source] = entry.value;
      if (entry.root != null) roots[source] = entry.root;
    }
    return { values, roots };
  }

  /** Read-only BYTEA components expose their type label, never transport Base64.
   * Keep the physical value separately for keys, prompts and later writes. */
  binaryDisplayValues(scope: RecordValues): RecordValues {
    const retired = this.retiredListReads.get(scope)?.snapshot;
    if (retired) {
      this.context();
      return structuredClone(retired.displayValues);
    }
    if (
      !this.vm ||
      !this.document.tables.some((table) => table.fields.some((field) => field.type === 'BYTEA'))
    )
      return {};
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(
      this.stringResult(
        () => this
          .trustedExpression`__hostWireJSON(Object.fromEntries(Object.values(__scopes[${this.id(scope)}] ?? {}).filter(cell=>cell.isBytea() && cell.binaryVisible).map(cell=>{
      let label;
      if(cell.kind==='column' || cell.isDetail()) {
        if(!__isXFByteArray(cell.binaryValue)) throw Error('BYTEA列値がありません。');
        label=cell.binaryValue.getExternalValue();
      } else label='<'+cell.binaryType+'>';
      return [cell.alias+'.'+cell.definition.id,label];
    })))`,
      ),
    ) as RecordValues;
  }

  /** XF100's physical SQL NULL sets a string sentinel, unlike an initialized numeric zero. */
  columnReadNulls(scope: RecordValues): string[] {
    const fields = this.states(scope);
    return Object.keys(scope).filter((source) => {
      const field = fields[source.replace('.', '_')];
      return field?.columnOrigin === 'read' && field.value === null;
    });
  }

  /** REFLECT uses the native setter's transfer value, not the unconverted input.
   * It changes value origin but never evaluation readiness (XF110:5067–5069).
   * Preserve rule assignment/state without rebinding or resetting row controls. */
  applyFilterReflection(scope: RecordValues, values: RecordValues) {
    if (!this.vm || !Object.keys(values).length) {
      Object.assign(scope, values);
      return;
    }
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const text = this.stringResult(() =>
      this.serialize(`__hostWireJSON(__wireEntryMap(${JSON.stringify(values)},(value,source) => {
      const cell=__scopes[${this.id(scope)}]?.[source.replace('.','_')];
      if (!cell) return value;
      const assigned=cell.ruleAssigned;
      cell.setValue(value);
      cell.ruleAssigned=assigned;
      // Keep exact numeric text; script getters alone can round Long/Double values.
      const transfer=cell.kind==='column' ? cell.columnReplyValue() : cell.raw;
      return transfer==null ? null : __transportText(transfer);
    }))`),
    );
    Object.assign(scope, JSON.parse(text) as RecordValues);
  }

  columnReplyValues(scope: RecordValues): RecordValues {
    const fields = this.states(scope);
    return Object.fromEntries(
      Object.entries(scope).map(([source, raw]) => {
        const field = fields[source.replace('.', '_')];
        const value = field && Object.hasOwn(field, 'replyValue') ? field.replyValue : raw;
        return [source, value == null ? null : String(value)];
      }),
    );
  }

  private setOld(scope: RecordValues, snapshot: RecordValues, fromRead = false, create = false) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const values = Object.fromEntries(
      Object.entries(snapshot).map(([source, value]) => [source.replace('.', '_'), value]),
    );
    this.serialize(`{
      const entries=Object.entries(${JSON.stringify(values)});
      for(let i=0;i<entries.length;i++) {
        const key=entries[i][0], value=entries[i][1];
        const cell=__scopes[${this.id(scope)}]?.[key]; if (cell) {
          if (${create} && cell.kind==='screen') cell.capturePrevious(cell.getNullValue(),true);
          else cell.capturePrevious(value,${fromRead});
        }
      }
    }`).dispose();
  }

  /** Virtual fields assigned by a rule are available to staged read predicates. */
  assignedSources(scope: RecordValues): string[] {
    if (!this.vm) return [];
    if (this.retiredListReads.get(scope)?.snapshot)
      return Object.entries(this.states(scope, true))
        .filter(([, state]) => state.ruleAssigned)
        .map(([binding]) => binding);
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(
      this.stringResult(() =>
        this.serialize(`__hostWireJSON(__wireEntries(__scopes[${this.id(scope)}] ?? {})
      .filter(pair => pair[1].ruleAssigned).map(pair => pair[0]))`),
      ),
    ) as string[];
  }

  states(scope: RecordValues, includeValueOrigin = false): Record<string, FieldState> {
    if (!this.vm) return {};
    const retired = this.retiredListReads.get(scope)?.snapshot;
    if (retired) {
      this.context(); // Closed/failed owners cannot be revived by detached data.
      const states: Record<string, FieldState> =
        typeof retired.states === 'string' ? JSON.parse(retired.states) : retired.states();
      if (!includeValueOrigin) for (const state of Object.values(states)) delete state.ruleAssigned;
      return states;
    }
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const text = this.stringResult(
      () =>
        this
          .trustedExpression`__hostWireJSON(__wireEntryMap(__scopes[${this.id(scope)}] ?? {},cell=>__snapshotField(cell,${includeValueOrigin})))`,
    );
    return JSON.parse(text);
  }

  /** XF390_DetailColumn.initialize: reset local columns, never inherited headers. */
  initializeReportDetailColumns(scope: RecordValues) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`{
      const fields=Object.values(__scopes[${this.id(scope)}] ?? {});
      for(let i=0;i<fields.length;i++) {
        const cell=fields[i];
        if(cell.kind!=='column') continue;
        cell.color='black'; cell.columnOrigin='initialize'; cell.ruleAssigned=false;
        if(cell.isClob())cell.clobCurrent=null;
        if(cell.isBytea() || cell.isBlobType()) cell.binaryValue=null;
      }
    }`).dispose();
  }

  /** XF110 RowNumber compares the detail column's native internal text, not
   * the DB/persistence snapshot: read NULL is 0/0.0, setter NULL is empty, and
   * Double -0.0 keeps its sign. Read only live detail scopes; never rehydrate
   * or overwrite raw values/origins. The caller guards precision first.
   * SubList:5685–5695,6561–6596,6635–6641; XFUtility:1005–1051. */
  batchGroupingTexts(scopes: RecordValues[], sources: string[]): Record<string, string>[] {
    if (!this.vm || !scopes.length) return scopes.map(() => ({}));
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(
      this.stringResult(() =>
        this
          .serialize(`__hostWireJSON(${JSON.stringify(scopes.map((scope) => this.id(scope)))}.map(id =>
      Object.fromEntries(${JSON.stringify(sources)}.flatMap(source => {
        const cell=__scopes[id]?.[source.replace('.','_')];
        if(cell?.kind!=='detail110' || !cell.detailNumeric()) return [];
        const value=cell.detailValue(cell.raw);
        const text=typeof value==='number'
          ? ['INTEGER','SMALLINT','BIGINT'].includes(cell.definition.type)
            ? BigInt(cell.raw).toString() : __javaNumeric.numberText(value)
          : String(value);
        return [[source,text]];
      }))
    ))`),
      ),
    ) as Record<string, string>[];
  }

  /** XF290 component internal strings for SQL keys/PDF/DataSourceImage/Barcode.
   * Never replace raw scope values: retain original ZIPNO/DIAL text, and avoid
   * Long getter boxes losing precision. XF290:892–954,1646,1834; XFTextField:5054–5112.
   * Key lookups read only their cells, not unrelated output components. */
  reportValues(scope: RecordValues, sources = Object.keys(scope)): RecordValues {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(
      this.stringResult(() =>
        this.serialize(`__hostWireJSON(__fromEntries(${JSON.stringify(sources)}.map(source => {
      const cell=__scopes[${this.id(scope)}]?.[source.replace('.','_')];
      const value=cell?.report ? cell.reportInternalValue() : cell?.kind==='column' ? cell.columnReplyValue() : null;
      // Raw/SQL/output snapshot, deliberately distinct from the XF390 sorted
      // column buffer below. Never box exact raw Long text as Number.
      return [source,value==null ? null : __transportText(value)];
    })))`),
      ),
    ) as RecordValues;
  }

  /** XF390:934–936: only visible sorted columns call internalValue.toString().
   * NULL must throw here even without a script asking valueChanged. Hidden
   * fields, SQL predicates and physical-order rows do not cross this boundary. */
  reportColumnBuffer(scope: RecordValues, sources: string[]): RecordValues {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(
      this.stringResult(() =>
        this.serialize(`__hostWireJSON(__fromEntries(${JSON.stringify(sources)}.map(source => {
      const cell=__scopes[${this.id(scope)}]?.[source.replace('.','_')];
      if(!cell) throw Error('PDF明細列が見つかりません: '+source);
      return [source,cell.reportColumnBufferValue()];
    })))`),
      ),
    ) as RecordValues;
  }

  /** XF290_ReferTable.isKeyNull asks the actual component, not raw NULL/empty
   * or a boxed getter: FLOAT internal 0.00 is different from 0/0.0. */
  reportNullSources(scope: RecordValues, sources: string[]): string[] {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(
      this.stringResult(() =>
        this.serialize(`__hostWireJSON(${JSON.stringify(sources)}.filter(source => {
      const cell=__scopes[${this.id(scope)}]?.[source.replace('.','_')];
      return cell && (cell.report || cell.kind==='column') && cell.isNull();
    }))`),
      ),
    ) as string[];
  }

  /** Only genuinely shared header cells, not shadowed physical detail columns. */
  sharedHeaderSources(scope: RecordValues): string[] {
    if (!this.vm) return [];
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const text = this.stringResult(() =>
      this.serialize(`__hostWireJSON(__wireEntries(__scopes[${this.id(scope)}] ?? {})
      .filter(pair => __headerCells[pair[0]]===pair[1]).map(pair => pair[0]))`),
    );
    const bindings = new Set<string>(JSON.parse(text));
    return Object.keys(scope).filter((source) => bindings.has(source.replace('.', '_')));
  }

  /** SubList:5767 resets the native validation flag independently of whether
   * the Web permits browser edits (virtual/PK/group cells stay protected).
   * A BU setEditable(false) still suppresses component-only scalar checks. */
  batchValidationEditable(scope: RecordValues): Record<string, boolean> {
    if (!this.vm) return {};
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(
      this.stringResult(() =>
        this.serialize(
          `__hostWireJSON(Object.fromEntries(Object.entries(__scopes[${this.id(scope)}] ?? {}).map(([key,field])=>[key,field.controls==='detail110' && typeof field.checkEditable==='boolean' ? field.checkEditable : field.isEditable()])))`,
        ),
      ),
    );
  }

  resetEditable(scope: RecordValues, except: string[] = []) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(
      `for (const [binding,field] of Object.entries(__scopes[${this.id(scope)}] ?? {})) if (!${JSON.stringify(except.map((source) => source.replace('.', '_')))}.includes(binding)) field.setEditable(true);`,
    ).dispose();
  }

  clearErrors(scope: RecordValues, except: string[] = []) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(
      `for (const [binding,field] of Object.entries(__scopes[${this.id(scope)}] ?? {})) if (!${JSON.stringify(except.map((source) => source.replace('.', '_')))}.includes(binding)) field.clearErrorState()`,
    ).dispose();
  }

  setFieldError(scope: RecordValues, source: string, message: string) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`{
      const cell=__scopes[${this.id(scope)}]?.[${JSON.stringify(source.replace('.', '_'))}];
      if (cell && !cell.invalid) { cell.setError(${JSON.stringify(message)}); cell.setError(true); }
    }`).dispose();
  }

  applyGraph(graph?: MapTransfer) {
    if (!graph) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(
      `__restoreGraph(__nativeParse(${JSON.stringify(JSON.stringify(graph))}));`,
    ).dispose();
  }

  mapGraph(selectedRoots?: MapTransferRoots): MapTransfer {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    // Only trusted server-offered native roots may promote a private row object
    // for processRow/LINKED. COLUMNS replies promote through the live return Map.
    return JSON.parse(
      this.stringResult(() =>
        this.serialize(
          (selectedRoots
            ? `{
            const refs=__wireValues(__nativeParse(${JSON.stringify(JSON.stringify(selectedRoots))}));
            for(let i=0;i<refs.length;i++) {
              const id=__wireRefId(refs[i]);
              if(id===undefined) continue;
              if(!__wireHas(__objects,id)) throw Error('選択されたネイティブ列が見つかりません。');
              __reference(__wireGet(__objects,id));
            }
          };`
            : '') + '__hostWireJSON(__exportGraph(instance.parmMap,instance.returnMap))',
        ),
      ),
    );
  }

  parameterMap(): ScriptParameters {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(this.stringResult(() => this.serialize('__hostMapJSON(instance.parmMap)')));
  }

  /** Native XF310 reads/removes this key only. Do not serialize unrelated guest
   * accessors or rebuild their held object references while consuming a message. */
  consumeInitialMessage(): string | undefined {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const text = this.stringResult(() =>
      this.serialize(`__hostWireJSON((() => {
      const map=instance.parmMap;
      const entry=__readInitialMessageEntry(map);
      if(!entry) return {};
      const value=entry.value;
      if(value!==null && typeof value!=='string') return {invalid:true};
      __deleteHostMapKey(map,'INITIAL_MESSAGE');
      return {message:value===null?'':value};
    })())`),
    );
    const result = JSON.parse(text) as { invalid?: true; message?: string };
    if (result.invalid) throw new StorageError('INITIAL_MESSAGE must be a string or null.', 422);
    return result.message;
  }

  removeMapKeys(name: 'parmMap' | 'returnMap', keys: readonly string[]) {
    if (!keys.length) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`{
      const keys=__nativeParse(${JSON.stringify(JSON.stringify(keys))});
      for(let i=0;i<keys.length;i++) __deleteHostMapKey(instance.${name},keys[i]);
    }`).dispose();
  }

  reconcileChildParameters(
    parameters: ScriptParameters,
    graph: MapTransfer | undefined,
    sent: MapTransfer | undefined,
  ) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`{
      const graph=__nativeParse(${JSON.stringify(JSON.stringify(graph ?? null))});
      __restoreGraph(graph);
      if(graph?.parametersMapId && graph.parametersMapId===${JSON.stringify(sent?.parametersMapId)})
        __restoreMapObject(__nativeParse(${JSON.stringify(JSON.stringify(parameters))}),graph,'parameters');
    }`).dispose();
  }

  clearOwnedParameters() {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize('__replaceMapData(instance.parmMap,{});').dispose();
  }

  putEnteredKeys(keys: RecordValues) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`{
      const pairs=__wireEntries(__nativeParse(${JSON.stringify(JSON.stringify(keys))}));
      for(let i=0;i<pairs.length;i++) __putHostMapKey(instance.parmMap,pairs[i][0],pairs[i][1]);
    }`).dispose();
  }

  /** XF300 key entry assigns its dialog-owned Map (XF300:1294). This is a
   * reference rebind, not an update of the shared Map. */
  rebindParameters(parameters: RecordValues) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(
      `instance.parmMap=new ScriptMap(__parse(${JSON.stringify(JSON.stringify(parameters))}));`,
    ).dispose();
  }

  /** Native fetch copies qualified arguments by reference before BR (XF300:1273).
   * Do not round-trip values through JSON: Long/object identity and number types survive. */
  copyQualifiedParameters(sources: { source: string; key: string }[]) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`{
      const map=instance.parmMap;
      for(const {source,key} of ${JSON.stringify(sources)})
        if(map.containsKey(source)) map.put(key,map.get(source));
    }`).dispose();
  }

  routeReturnTo(target: unknown) {
    const route = target == null ? '' : String(target);
    if (route === this.functionId) this.removeMapKeys('returnMap', ['RETURN_TO']);
    else if (route === 'MENU') this.mergeReturnMap({ RETURN_TO: 'MENU' });
  }

  /** Shallow putAll from a child whose graph invoke has already applied to this VM.
   * Resolve its entry identities against LIVE objects, not the older child snapshot:
   * intervening caller rules may have mutated those shared objects after the return. */
  mergeReturnMap(values: ScriptParameters, roots?: MapTransfer['returned']) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`{
      const raw=__nativeParse(${JSON.stringify(JSON.stringify(values))});
      const roots=__graphRoots(__nativeParse(${JSON.stringify(JSON.stringify(roots ?? null))}));
      const pairs=__wireEntries(__restoreMap(raw,roots));
      for(let i=0;i<pairs.length;i++) __putHostMapKey(${this.syncRead ? '__borrowedMaps().returnMap' : 'instance.returnMap'},pairs[i][0],pairs[i][1]);
    }`).dispose();
  }

  /** Reattach the failed owner's already captured return Map, not its input copy. */
  restoreCapturedReturnMap() {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`{
      const map=__wireGet(__objects,__incomingGraph?.returnedMapId);
      if(!__isScriptMap(map)) __transportRefusal('returnMap must be a Map');
      instance.returnMap=map;
    }`).dispose();
  }

  /** One live-VM snapshot for close-time public Maps and their matching graph. */
  snapshotMaps(
    strict = false,
    returnEdits?: ScriptParameters,
  ): {
    parameters: ScriptParameters;
    returnMap: ScriptParameters;
    graph: MapTransfer;
  } {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    if (this.borrowedRules) {
      if (returnEdits)
        throw terminalHostError(
          new Error(
            this.borrowedList
              ? 'Mixed legacy list return editing.'
              : 'Mixed legacy sync read return editing.',
          ),
        );
      return JSON.parse(this.stringResult(() => this.serialize('__hostRuntimeSnapshot()')));
    }
    return JSON.parse(
      this.stringResult(() =>
        this.serialize(
          `__hostWireJSON(__snapshotMaps(() => ({parmMap:instance.parmMap,returnMap:instance.returnMap}),
            ${
              returnEdits
                ? `(maps) => {
              const values=__nativeParse(${JSON.stringify(JSON.stringify(returnEdits))});
              const pairs=__wireEntries(__restoreMap(values));
              for(let i=0;i<pairs.length;i++) __putHostMapKey(maps.returnMap,pairs[i][0],pairs[i][1]);
            }`
                : 'undefined'
            },${strict ? 'true' : '__callWireOwner'}))`,
        ),
      ),
    );
  }

  /** XF310.closeFunction: String/Long99 stay99; guest Numbers represent Double,
   * including FLOAT getters, whose native text99.0 does not suppress the30 code. */
  prepareDeleteReturn() {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`{
      const map=instance.returnMap;
      __assertTransportObject(map);
      if(!__isScriptMap(map)) throw Error('returnMap must be a Map');
      __mapBacking(map);
      const code=map.get('RETURN_CODE');
      if(!(${retainsDeleteCode})(code,__isLongBox(code) ? code.text : undefined)) map.put('RETURN_CODE','30');
    }`).dispose();
  }

  /** Materialize all terminal callbacks before applying XF310 DELETE close to
   * the final code. Updating the live Map without getters aligns its wire values,
   * graph roots and aliased nodes; no serializer may run before the checkpoint. */
  finalizeDeleteReturn(): {
    parameters: ScriptParameters;
    returnMap: ScriptParameters;
    graph: MapTransfer;
  } {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(
      this.stringResult(() =>
        this.serialize(`__hostWireJSON(__snapshotMaps(
      () => ({parmMap:instance.parmMap,returnMap:instance.returnMap}),
      (maps,read) => {
        const map=maps.returnMap, code=read(map,'RETURN_CODE');
        const retained=(${retainsDeleteCode})(code,__isLongBox(code) ? read(code,'text') : undefined);
        Object.defineProperty(__mapBacking(map),'RETURN_CODE',{value:retained ? code : '30',writable:true,enumerable:true,configurable:true});
      }
    ))`),
      ),
    );
  }

  /** Validate structural transfer before merge; RETURN_CODE may be absent
   * because the native success tail writes it only after the receipt. */
  preflightDirectRecordReturn() {
    const maps = this.snapshotMaps(true);
    if (Buffer.byteLength(JSON.stringify(maps), 'utf8') > 16 * 1024 * 1024)
      throw webLimitRefusal('単票の戻り値が転送上限を超えました。');
    return maps.returnMap;
  }

  /** XF200.closeFunction changes only the live code 00, without replacing its Map. */
  normalizeRecordCloseCode(code: '11' | '21') {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.trustedExpression`((code) => {
      const map = __borrowedMaps().returnMap;
      const current = __wireDescriptor(__mapBacking(map), 'RETURN_CODE');
      if (current && __wireHasOwn(current, 'value') && current.value === '00')
        __putHostMapKey(map, 'RETURN_CODE', code);
    })(${code})`.dispose();
  }

  /** XF290 missing-row/error close changes only the code (:316,661), not the Map. */
  setReportReturnCode(code: '01' | '99') {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`{
      if(!__isScriptMap(instance.returnMap)) throw Error('returnMap must be a Map');
      __mapBacking(instance.returnMap);
      instance.returnMap.put('RETURN_CODE',${JSON.stringify(code)});
    }`).dispose();
  }

  /** Native FILE_NAME is assigned before writing the PDF (:418–425). A later
   * render failure keeps this inert name, but never receives a download handle. */
  setReportFileName(name: string) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.serialize(`{
      ${
        this.borrowedHeader
          ? `__putHostMapKey(__borrowedMaps().returnMap,'FILE_NAME',${JSON.stringify(name)});`
          : `
      if(!__isScriptMap(instance.returnMap)) throw Error('returnMap must be a Map');
      __mapBacking(instance.returnMap);
      instance.returnMap.put('FILE_NAME',${JSON.stringify(name)});`
      }
    }`).dispose();
  }

  /** XF290 output publication: drain guest getters before the report checkpoint.
   * FILE_NAME (:424) is independent of close's string99 commit suppression.
   * OUTPUT_ID is its Web-only portable handle; both retain shared Map roots. */
  finalizeBorrowedReportReturn(output?: { name: string; id: string }) {
    if (!this.borrowedHeader) throw terminalHostError(new Error('Unregistered report Map.'));
    if (output) {
      this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
      this.serialize(`{
        const slot=__wireDescriptor(instance,'returnMap');
        if(!slot || !__wireHasOwn(slot,'value') || !__isScriptMap(slot.value))
          __transportRefusal('returnMap must be a Map in an owned data slot');
        __putHostMapKey(slot.value,'OUTPUT_ID',${JSON.stringify(output.id)});
      }`).dispose();
    }
    return this.snapshotMaps(true);
  }

  finalizeReportReturn(
    output?: { name: string; id: string },
    preserveFileName = false,
  ): {
    parameters: ScriptParameters;
    returnMap: ScriptParameters;
    graph: MapTransfer;
  } {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(
      this.stringResult(() =>
        this.serialize(`__hostWireJSON(__snapshotMaps(
      () => ({parmMap:instance.parmMap,returnMap:instance.returnMap}),
      (maps,read) => {
        const map=maps.returnMap, code=read(map,'RETURN_CODE');
        (${retainsDeleteCode})(code,__isLongBox(code) ? read(code,'text') : undefined);
        const output=${JSON.stringify(output ?? null)};
        if(output) {
          const data=__mapBacking(map);
          if(!${preserveFileName}) Object.defineProperty(data,'FILE_NAME',{value:output.name,writable:true,enumerable:true,configurable:true});
          Object.defineProperty(data,'OUTPUT_ID',{value:output.id,writable:true,enumerable:true,configurable:true});
        }
      }
    ))`),
      ),
    );
  }

  returnMap(): ScriptParameters {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    return JSON.parse(this.stringResult(() => this.serialize('__hostMapJSON(instance.returnMap)')));
  }

  /** Text-only implicit BYTEA controls may hold any script text during reads.
   * Refuse unsupported conversion only for columns an INSERT/UPDATE will write. */
  assertNativeWriteValues(scope: RecordValues, table: ModelTable, fields: string[]) {
    const bytea = table.fields.filter(
      (field) => field.type === 'BYTEA' && fields.includes(field.id),
    );
    if (!this.vm || !bytea.length) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const field = this.stringResult(
      () =>
        this
          .trustedExpression`Object.values(__scopes[${this.id(scope)}] ?? {}).find(cell=>cell.table===${table.id} && cell.alias===${table.id} && ${bytea.map((field) => field.id)}.includes(cell.definition.id) && cell.byteaTextWritePending())?.definition.id ?? ''`,
    );
    if (field)
      throw new StorageError(
        'BYTEAのテキスト現在値は保存できません。ネイティブbyte[]に置き換えてください: ' +
          table.id +
          '.' +
          field,
        422,
        table.id + '.' + field,
      );
  }

  assertValid(scope: RecordValues, table?: ModelTable) {
    for (const [binding, field] of Object.entries(this.states(scope))) {
      const source =
        table?.fields.find((field) => table.id + '_' + field.id === binding)?.id ??
        Object.keys(scope).find((source) => source.replace('.', '_') === binding) ??
        binding;
      if (field.invalid)
        throw new FieldValidationError(
          field.error || field.warning || '入力を確認してください。',
          source,
        );
    }
  }

  /** Accept a validated aggregate header draft without replaying BU or changing oldValue. */
  applyInput(table: ModelTable, values: RecordValues, scope: RecordValues) {
    // A newly acknowledged input turn must not inherit a deadline from before
    // the user/child wait. Keep the same bounded budget as every other entry.
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.bind(table, values, scope);
    return this.collect(table, values, scope, undefined, false);
  }

  evaluate(
    table: ModelTable,
    fn: ModelFunction,
    values: RecordValues,
    event: string,
    phase: string,
    previous?: RecordValues,
    scope: RecordValues = {},
    scopeWrites?: RecordValues,
    checkErrors = true,
    readScope?: 'QUERY' | 'ROW',
    nativeWildcard = false,
    observeRuleBody?: () => () => void,
  ): RecordValues {
    const scripts = this.scripts(table, fn, event, phase, readScope, nativeWildcard);
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.bind(table, values, scope, previous);
    const bodyFinished = scripts.length ? observeRuleBody?.() : undefined;
    this.run(scripts, event + '/' + phase);
    bodyFinished?.();
    return this.collect(table, values, scope, scopeWrites, checkErrors);
  }

  async evaluateAsync(
    table: ModelTable,
    fn: ModelFunction,
    values: RecordValues,
    event: string,
    phase: string,
    previous?: RecordValues,
    scope: RecordValues = {},
    scopeWrites?: RecordValues,
    checkErrors = true,
    readScope?: 'QUERY' | 'ROW',
    nativeWildcard = false,
    observeRuleBody?: () => () => void,
  ): Promise<RecordValues> {
    if (!this.asyncVm) throw new Error('対話実行が設定されていません。');
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.generatedReadPhase(() => this.bind(table, values, scope, previous));
    const scripts = this.scripts(table, fn, event, phase, readScope, nativeWildcard);
    const bodyFinished = scripts.length ? observeRuleBody?.() : undefined;
    for (const source of this.sources(scripts, event + '/' + phase)) {
      this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
      this.ruleBodyTurns++;
      const resumedBefore = this.#ruleResumeCount;
      const helperReturnsBefore = this.#reportHelperReturns.length;
      try {
        this.unwrap(
          await callGuestAsync(this.asyncVm, this.ownerCommand!, [source.text]),
          source.label,
        ).dispose();
        this.evaluators?.assertActive();
      } catch (error) {
        if (error instanceof RuleScriptError) {
          error.resumedRule = resumedBefore !== this.#ruleResumeCount;
          error.reportHelperReturns = this.#reportHelperReturns.slice(helperReturnsBefore);
        }
        markRuleBodyError(error);
      } finally {
        this.ruleBodyTurns--;
      }
    }
    bodyFinished?.();
    return this.generatedReadPhase(() =>
      this.collect(table, values, scope, scopeWrites, checkErrors),
    );
  }

  private scripts(
    table: ModelTable,
    fn: ModelFunction,
    event: string,
    phase: string,
    readScope?: 'QUERY' | 'ROW',
    nativeWildcard = false,
  ) {
    return [...table.scripts, ...fn.scripts].filter(
      (script) =>
        matchesRuleEvent(script, event, phase, nativeWildcard) &&
        (!readScope || (script.attributes.ReadScope === 'QUERY' ? 'QUERY' : 'ROW') === readScope),
    );
  }

  /** Native SubList keeps cell assignments from the throwing BU rule. */
  collectAfterScriptError(table: ModelTable, values: RecordValues, scope: RecordValues) {
    this.collect(table, values, scope, undefined, false);
  }

  private collect(
    table: ModelTable,
    values: RecordValues,
    scope: RecordValues,
    scopeWrites: RecordValues | undefined,
    checkErrors: boolean,
  ) {
    const final = this.states(scope);
    const headerFinal =
      this.headerScope && this.headerScope !== scope ? this.states(this.headerScope) : undefined;
    const sharedHeaders = headerFinal ? new Set(this.sharedHeaderSources(scope)) : undefined;
    const changed = { ...values };
    for (const [source] of Object.entries(scope)) {
      const cell = final[source.replace('.', '_')];
      if (!cell) continue;
      const value = cell.value === null ? null : String(cell.value);
      // A shadowed physical detail change is not a header write.
      if (
        scopeWrites &&
        value !== scope[source] &&
        !(headerFinal?.[source.replace('.', '_')] && !sharedHeaders?.has(source))
      )
        scopeWrites[source] = value;
      scope[source] = value;
    }
    if (headerFinal && this.headerScope) {
      for (const source of Object.keys(this.headerScope)) {
        const cell = headerFinal[source.replace('.', '_')];
        if (!cell) continue;
        const value = cell.value === null ? null : String(cell.value);
        if (scopeWrites && value !== this.headerScope[source]) scopeWrites[source] = value;
        this.headerScope[source] = value;
      }
    }
    const tableFinal =
      headerFinal && table.id !== this.scopeTables.get(this.id(scope))?.id ? headerFinal : final;
    for (const field of table.fields) {
      const cell = tableFinal[table.id + '_' + field.id];
      if (cell) changed[field.id] = cell.value === null ? null : String(cell.value);
    }
    if (this.batchScope && this.batchScope !== scope) {
      const batch = this.states(this.batchScope);
      for (const source of Object.keys(this.batchScope)) {
        const cell = batch[source.replace('.', '_')];
        if (cell) this.batchScope[source] = cell.value === null ? null : String(cell.value);
      }
    }
    if (checkErrors) this.assertValid(scope, table);
    return changed;
  }

  run(scripts: ModelScript[], label: string) {
    if (this.#ownerlessLogin) this.operations = 0;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.context();
    for (const source of this.sources(scripts, label)) {
      // Native read scripts may commit/rollback; trusted host serializers may not.
      this.ruleBodyTurns++;
      try {
        const ruleBody = () => this.evalOwner(source.text, source.label, ruleBodyTurn);
        (this.syncControl || this.syncRead
          ? ruleBody()
          : this.withSynchronousBudget(ruleBody)
        ).dispose();
        if (!this.#restrictedLoginClose()) this.evaluators?.assertActive();
      } catch (error) {
        markRuleBodyError(error);
      } finally {
        this.ruleBodyTurns--;
      }
    }
  }

  private *sources(scripts: ModelScript[], label: string) {
    if (scripts.length) this.scriptObserved = true;
    const binding = this.reportBinding;
    const wrap = (text: string) => {
      if (binding === undefined)
        return '__nativeEval(' + JSON.stringify(compatibleScript(text)) + ')';
      const lowered = retainedOwnerProgram(text, 'XF390 ' + label);
      return (
        '__evalReportScript(' +
        binding +
        ',' +
        JSON.stringify(lowered.text) +
        ',' +
        JSON.stringify(lowered.names) +
        ')'
      );
    };
    const shared = scriptFunctionsText(this.document.scripts);
    for (const script of scripts) {
      // All native owner evalScript methods append directly per nonempty body.
      // Session.java:806–807 instead evaluates LoginScript by itself.
      const source = assembleScript(script.text, script.event === 'LoginScript' ? '' : shared);
      if (source !== undefined)
        yield {
          text: wrap(source),
          label: (script.name || script.id) + ' [' + label + ']',
        };
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.retiredListReads = new WeakMap();
    this.listRefers.clear();
    try {
      this.evaluators?.close();
    } finally {
      for (const fn of [...this.trustedExpressions.values(), ...this.listBindingTemplates.values()])
        fn.dispose();
      this.trustedExpressions.clear();
      this.listBindingTemplates.clear();
      this.listBindingMetadata.clear();
      this.trustedParser?.dispose();
      this.ownerCloseBridge?.dispose();
      this.ownerCommand?.dispose();
      this.ownerCommand = undefined;
      this.deniedFieldReader?.dispose();
      this.trustedErrorReader?.dispose();
      this.trustedParser = undefined;
      this.trustedErrorReader = undefined;
      (this.vm ?? this.asyncVm)?.dispose();
    }
  }
}

/** A direct XF200 request has no dialog or child dispatch. Only checkpoint
 * conflicts may suspend an authored rule. Reuse the 7c fixed-view operator lane. */
export function directRecordRules(
  db: DatabaseSync,
  document: ModelDocument,
  functionId: string,
  input: ScriptParameters,
  code: string,
  receiver: OwnerClose,
  projection: RegisteredOfferProjection,
  withView: BorrowedRuleBinding['withView'],
  log: (message: string) => void,
  reserveEvaluatorNumbers?: (tableId: string) => RecordValues,
) {
  let attempt = 0;
  const turn: OperatorStatementTurn = {
    policy: privateOperatorStatementPolicy(db),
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
    onDiagnostic: (entry) => log(formatStatementDiagnostic(entry)),
  };
  return new RuleExecution(
    db,
    document,
    functionId,
    input,
    undefined,
    { put: { RETURN_CODE: code }, remove: [] },
    { main: receiver },
    projection,
    undefined,
    {
      suspendRecordCommit: true,
      directRecordStatements: turn,
      notice: log,
      withView,
      classify: (view, request) =>
        classifyTableOperatorConstruction(view, document, request, {
          logicalReadIds: true,
          logicalWriteIds: true,
        }),
      execute: (request) =>
        withView((view) => {
          const release =
            operatorStatementTurn(view) === turn
              ? undefined
              : bindOperatorStatementTurn(view, turn);
          try {
            const tracked = executeWorkspaceOperator(view, {
              input: request,
              functionId,
              statement: { notice: log },
            });
            return (
              tracked ?? dispatchTableOperator(view, document, request, functionId, () => {}, turn)
            );
          } finally {
            release?.();
          }
        }),
      control: () => {
        throw terminalHostError(new Error('Direct XF200 requires its checkpoint continuation.'));
      },
      reserveEvaluatorNumbers: (tableId) => {
        if (!reserveEvaluatorNumbers)
          throw new Error('Direct Evaluator AUTO_NUMBER requires workspace reservation.');
        return reserveEvaluatorNumbers(tableId);
      },
    },
  );
}

export type SyncReadOwner = Readonly<{
  coordinator: ApplicationTransactionCoordinator<DatabaseSync>;
  parent?: TransactionOwner;
  authorize: (functionId: string) => void;
  authorizeApproval?: (functionId: string) => void;
  /** Real workspace registration: bind the admitted facade, never open a legacy transaction. */
  workspace?: Readonly<{
    bind: (view: DatabaseSync) => void;
    onReceipt: (receipt: WorkspaceCommitReceipt) => void;
    assertOffer: (rows: readonly { table: string; key: RecordValues }[]) => void;
    independent?: IndependentOperators;
    notice?: (text: string) => void;
    onNativeClose?: (returnCode: string) => void;
  }>;
}>;
export type SyncReadClosed = {
  kind: 'closed';
  parameters: ScriptParameters;
  returnMap: ScriptParameters;
  graph: MapTransfer;
  diagnostics: string[];
  sublistReply?: 'ERROR' | 'EXIT';
  receipt?: WorkspaceCommitReceipt;
};
export type SyncReadCloseConflict = {
  kind: 'checkpoint-conflict';
  conflict: WorkspaceMergeConflict;
  retry: () => SyncReadClosed | SyncReadCloseConflict;
};
export type SyncReadResult<T> =
  | { kind: 'read'; value: T; diagnostics: string[] }
  | SyncReadClosed
  | SyncReadCloseConflict;
export type SyncOwnedActionResult<T> =
  | SyncReadClosed
  | { kind: 'action'; value: T; diagnostics: string[]; receipt?: WorkspaceCommitReceipt }
  | {
      kind: 'checkpoint-conflict';
      conflict: WorkspaceMergeConflict;
      retry: () => SyncOwnedActionResult<T>;
    };
export type SyncOwnedLease = Readonly<{
  authorize: () => void;
  ended: () => boolean;
  act: <Input, T>(
    prepare: () => Input,
    run: (input: Input) => {
      value?: T;
      checkpoint?: boolean;
      retire?: boolean;
      step?: import('./application-workspace-port').WorkspaceStep;
    },
    approval?: import('./application-workspace-port').WorkspaceStep,
    lane?: 'preview',
  ) => SyncOwnedActionResult<T>;
  addition: <T>(
    prepare: () => void,
    run: (owner: TransactionOwner) => Promise<T>,
    exits: (value: T) => boolean,
  ) => Promise<T>;
  dispose: () => void;
}>;
export type SyncReadEnding = Readonly<{
  isClosed: () => boolean;
  isClosing: () => boolean;
  onFault: (error: RuleScriptError) => void;
  missing: (diagnostic: string) => void;
}>;
type SyncActionEnding = SyncReadEnding &
  Readonly<{
    rewind: () => void;
    close: (origin?: 'statement-rollback') => void;
    holdAfterDeleteVeto: () => boolean;
    log: (message: string) => void;
    hold: () => SyncOwnedLease;
  }>;

/** 7c's one-shot withRules driver. Borrow an existing Session as a root or a
 * child; only the source-backed XF300 missing-key close nominates a commit.
 * The synchronous readers hold the test port's stable view only for this call. */
export function withOwnedReadRules<T, Prepared>(
  ownership: SyncReadOwner,
  functionId: string,
  batch: boolean,
  parameters: () => ScriptParameters,
  prepare: (db: DatabaseSync) => Prepared,
  run: (
    db: DatabaseSync,
    rules: RuleExecution,
    ending: SyncActionEnding,
    prepared: Prepared,
  ) => T | undefined,
  retainXf310 = false,
): SyncReadResult<T> {
  const { coordinator, parent, authorize } = ownership;
  authorize(functionId);
  const failure = (
    action: string,
    outcome: {
      kind: string;
      reason?: string;
      fault?: { kind: string; cause?: unknown };
      cleanup?: unknown;
    },
  ) => {
    const error =
      outcome.fault?.cause ??
      new Error(
        'Sync read ' + action + ': ' + (outcome.reason ?? outcome.fault?.kind ?? outcome.kind),
      );
    return terminalHostError(
      outcome.cleanup === undefined
        ? error
        : new AggregateError([error, outcome.cleanup], 'Sync read fault cleanup failed.'),
    );
  };
  const loan = coordinator.borrow(randomUUID(), parent);
  if (loan.kind !== 'owned') throw failure('admission', loan);
  const owner = loan.owner;
  const session = coordinator.session;
  const binding = { coordinator, owner };
  let pinned: DatabaseSync | undefined;
  let held = false;
  let ended = false;
  let wait:
    | (import('./application-workspace-port').WorkspaceStep & {
        epoch: import('./application-workspace-port').WorkspaceEpoch;
      })
    | undefined;
  let rules: RuleExecution | undefined;
  let closed = false;
  let closing = false;
  let commitMissing = false;
  let previewTurn = false;
  let admissionRefusal = false;
  let inputRefusal = false;
  let sublistReply: 'ERROR' | 'EXIT' | undefined;
  const diagnostics: string[] = [];
  const log = (message: string) => {
    if (message) diagnostics.push(message.slice(0, 16_384));
    if (diagnostics.length > 200) diagnostics.shift();
  };
  const assertView = (db: DatabaseSync) => {
    try {
      authorizeConnection(db);
      const live = runtimeSession(db);
      if (
        !db.isOpen ||
        !db.isTransaction ||
        (pinned && db !== pinned) ||
        live.id !== session.sessionId ||
        live.document !== session.definitionId ||
        live.revision !== session.definitionRevision ||
        TableEvaluators.inOperation(db) ||
        (!previewTurn && isTransactionCheckpointProhibited(db)) ||
        isOfferProjection(db) ||
        operatorStatementTurn(db)
      )
        throw new Error('Sync read has an invalid transaction or Session view.');
    } catch (cause) {
      throw terminalHostError(cause);
    }
  };
  const inspect = <V>(read: (db: DatabaseSync) => V) => {
    if (!coordinator.activeEpoch(owner))
      throw terminalHostError(new Error('Sync read has no active owner.'));
    return coordinator.manual(owner, (db) => {
      assertView(db);
      return read(db);
    });
  };
  const withView = <V>(read: (db: DatabaseSync) => V) => {
    try {
      authorize(functionId);
    } catch (cause) {
      throw terminalHostError(cause);
    }
    return inspect(read);
  };
  const rewind = () => {
    withView(assertTransactionCheckpointAllowed);
    const result = coordinator.rewind(owner);
    if (result.kind !== 'rewound') throw failure('rewind', result);
    withView(() => {}); // Never resume this one-shot reader on a stale connection.
  };
  const dispose = () => {
    const vm = rules;
    rules = undefined;
    vm?.close();
  };
  const retire = () => {
    dispose();
    const result = coordinator.retire(owner);
    ended = true;
    if (result.kind !== 'returned') throw failure('return', result);
  };
  const failAction = (cause: unknown): never => {
    ended = true;
    dispose();
    if (coordinator.activeEpoch(owner)) {
      const outcome = coordinator.failOwner(owner, { kind: 'failed', cause });
      if (outcome.kind === 'terminal' && outcome.cleanup !== undefined)
        throw failure('discard', outcome);
    }
    throw terminalHostError(cause);
  };
  try {
    // Authorization may expire during borrow. Return an admitted right before
    // any rule or SQL input; a denial later in a running rule is terminal.
    try {
      authorize(functionId);
    } catch (error) {
      admissionRefusal = true;
      throw error;
    }
    if (ownership.workspace) coordinator.manual(owner, ownership.workspace.bind);
    const { db, document, fn, prepared, input } = inspect((db) => {
      try {
        const { document } = runtimeApplication(db);
        const fn = document.functions.find((item) => item.id === functionId);
        if (!fn) throw new StorageError('機能が見つかりません。', 404);
        if (!(batch ? fn.type === 'XF110' : ['XF200', 'XF300', 'XF310'].includes(fn.type)))
          throw new StorageError('この機能タイプの同期読取は未対応です。', 422);
        return {
          db,
          document,
          fn,
          prepared: prepare(db),
          input: readCallWireParameters(parameters()),
        };
      } catch (error) {
        inputRefusal = error instanceof StorageError && !isTerminalHostError(error);
        throw error;
      }
    });
    pinned = db;
    let attempt = 0;
    const statement: OperatorStatementTurn = {
      policy: privateOperatorStatementPolicy(db),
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
      onDiagnostic: (entry) => {
        const text = formatStatementDiagnostic(entry);
        log(text);
        ownership.workspace?.notice?.(text);
      },
    };
    const noteSignal = (signal: OwnerCloseSignal) => {
      if (signal.origin === 'operator-constructor') log(signal.diagnostic);
      if (signal.origin === 'native-catch') log(signal.error.message);
    };
    let realWriteTurn = false;
    let rowPreviewTurn = false;
    let statementRollbackClose = false;
    const main = new OwnerClose(
      fn.type,
      (signal) => {
        noteSignal(signal);
        // XF300 rewinds at the setter. XF200/XF310 latch the native closing
        // flag instead; XF110 main (the factory receiver) only hides.
        if (fn.type === 'XF300') rewind();
        closing = closing || fn.type === 'XF200' || fn.type === 'XF310';
        closed = true;
        if (fn.type === 'XF310') ownership.workspace?.onNativeClose?.('99');
      },
      binding,
    );
    const sublist = batch
      ? new OwnerClose(
          'XF110_SubList',
          (signal) => {
            noteSignal(signal);
            sublistReply = 'ERROR';
            closed = true;
          },
          binding,
        )
      : undefined;
    const projection = new RegisteredOfferProjection(coordinator, owner, document);
    rules = new RuleExecution(
      db,
      document,
      fn.id,
      input,
      undefined,
      fn.type === 'XF110' || fn.type === 'XF310'
        ? { put: { RETURN_CODE: '21' }, remove: [] }
        : undefined,
      { main, sublist },
      projection,
      undefined,
      {
        withView,
        notice: ownership.workspace?.notice,
        aggregateEvaluatorStatements: retainXf310 && ownership.workspace ? statement : undefined,
        classify: (view, request) => {
          try {
            return classifyTableOperatorConstruction(view, document, request);
          } catch (error) {
            throw terminalHostError(error);
          }
        },
        execute: (request) =>
          withView((view) => {
            const unbind = bindOperatorStatementTurn(view, statement);
            try {
              return dispatchTableOperator(
                view,
                document,
                request,
                functionId,
                () => {},
                statement,
              );
            } finally {
              unbind();
            }
          }),
        control: ({ action, args }) => {
          withView(() => {});
          switch (action) {
            case 'rollback':
              rewind();
              return null;
            case 'cancel':
              if (args[0] !== '') break; // requires a dialog/retained turn
              closed = true;
              if (batch) {
                sublistReply = 'EXIT';
                return null;
              }
              closing = true;
              return fn.type === 'XF310' ? '21' : '01';
            case 'status':
            case 'log':
              log(String(args[0] ?? ''));
              return null;
            case 'commit':
            case 'call':
            case 'sessionCall':
            case 'dialog':
            case 'checklist':
            case 'workspaceFile':
              break;
            default:
              throw new OwnerTurnInvariantError(
                'protocol',
                'Invalid synchronous read control: ' + action,
              );
          }
          // In particular, never start a merge from a sync JS frame that
          // cannot suspend on conflict. W1 admits a retained checkpoint lane.
          // A03 compatibility guard: the old synchronous XF310 frame cannot
          // deliver a suspended guest continuation. Never retry the read here.
          throw new OwnerTurnInvariantError(
            'turn',
            'Owner close: unported synchronous read control: ' + action,
          );
        },
      },
    );
    const independent = retainXf310 && ownership.workspace?.independent;
    if (independent) {
      const assertWriteTurn = () => {
        authorize(functionId);
        if (!realWriteTurn)
          throw terminalHostError(
            new Error('Independent Session writes are prohibited during row preview.'),
          );
      };
      const admission = independent(
        () => owner,
        () => authorize(functionId),
        assertWriteTurn,
      );
      rules.bindIndependentOperators(
        {
          ...admission,
          execute: (id, command, notice) => {
            // The retained row preview may read the independent committed
            // image and deliver a statement notice, but must never persist it.
            if (rowPreviewTurn && !/^(select|count)$/i.test(command.input.operation))
              assertWriteTurn();
            return admission.execute(id, command, notice);
          },
        },
        (text) => {
          log(text);
          ownership.workspace?.notice?.(text);
        },
        () => realWriteTurn || rowPreviewTurn,
      );
    }
    rules.onGeneratedReadFailure = log;
    if (sublist) rules.setBatchEditing(true);
    const closedValue = (): SyncReadClosed => {
      const maps = rules!.snapshotMaps(true);
      validateReturnMap(maps.returnMap, functionId);
      if (statementRollbackClose && maps.returnMap.RETURN_CODE === '99')
        ownership.workspace?.onNativeClose?.('99');
      return {
        kind: 'closed',
        ...maps,
        diagnostics: [...diagnostics],
        ...(sublistReply && { sublistReply }),
      };
    };
    const park = (
      step: import('./application-workspace-port').WorkspaceStep = { stepId: randomUUID() },
    ) => {
      const outcome = coordinator.wait(owner, step);
      if (outcome.kind !== 'waiting') throw failure('wait', outcome);
      wait = { ...step, epoch: outcome.retained.epoch };
    };
    const lease: SyncOwnedLease = Object.freeze<SyncOwnedLease>({
      authorize: () => authorize(functionId),
      ended: () => ended,
      act: (prepare, run, approval, lane) => {
        authorize(functionId);
        if (
          !wait ||
          ended ||
          wait.approvalId !== approval?.approvalId ||
          (approval && (wait.stepId !== approval.stepId || wait.revision !== approval.revision))
        )
          throw new StorageError('一括編集の操作は既に終了しています。', 409);
        const waiting = wait;
        const resumed = coordinator.resume(owner, waiting);
        if (resumed.kind === 'refused')
          throw new StorageError('一括編集の操作を再開できません。', 409);
        wait = undefined;
        if (resumed.kind !== 'resumed') return failAction(failure('resume', resumed));
        let input;
        try {
          // Recheck authority after the borrow, before inspecting the input.
          authorize(functionId);
          input = inspect(prepare);
        } catch (error) {
          if (isTerminalHostError(error)) return failAction(error);
          try {
            park(waiting);
          } catch (cause) {
            return failAction(cause);
          }
          throw error;
        }
        try {
          const decision = (() => {
            rowPreviewTurn = previewTurn = lane === 'preview';
            realWriteTurn = !previewTurn;
            try {
              return run(input);
            } finally {
              rowPreviewTurn = previewTurn = false;
              realWriteTurn = false;
            }
          })();
          withView(() => {});
          const result =
            closed && !decision.step
              ? closedValue()
              : { kind: 'action' as const, value: decision.value!, diagnostics: [...diagnostics] };
          const finish = () => {
            if (decision.step) park(decision.step);
            else if (closed || decision.retire) retire();
            else park();
          };
          if (!decision.checkpoint) {
            finish();
            return result;
          }
          const settle = (
            outcome: ReturnType<typeof coordinator.checkpoint>,
          ): SyncOwnedActionResult<NonNullable<typeof decision.value>> => {
            if (outcome.kind === 'merge-conflict')
              return {
                kind: 'checkpoint-conflict',
                conflict: outcome,
                retry: () => {
                  authorize(functionId);
                  if (ended) throw new StorageError('一括編集の操作は既に終了しています。', 409);
                  return settle(
                    coordinator.retryCheckpoint(owner, randomUUID(), outcome, (view) => {
                      authorize(functionId);
                      assertView(view);
                      return true;
                    }),
                  );
                },
              };
            if (outcome.kind === 'terminal' && outcome.receipt)
              ownership.workspace?.onReceipt(outcome.receipt);
            if (outcome.kind !== 'committed') {
              if (outcome.kind === 'refused')
                throw new StorageError('一括編集の確定を再開できません。', 409);
              const error = failure('native action checkpoint', outcome);
              if (outcome.kind === 'terminal' && outcome.receipt)
                Object.assign(error, { receipt: outcome.receipt });
              return failAction(error);
            }
            try {
              ownership.workspace?.onReceipt(outcome.receipt);
              withView(() => {});
              finish();
            } catch (error) {
              return failAction(
                Object.assign(terminalHostError(error), { receipt: outcome.receipt }),
              );
            }
            return { ...result, receipt: outcome.receipt };
          };
          withView(assertTransactionCheckpointAllowed);
          return settle(
            coordinator.checkpoint(owner, randomUUID(), {
              kind: 'native-automatic',
              decision: 'commit',
            }),
          );
        } catch (error) {
          return failAction(error);
        }
      },
      addition: async (prepare, run, exits) => {
        authorize(functionId);
        if (!wait || wait.approvalId || ended || !ownership.workspace)
          throw new StorageError('一括編集の操作は既に終了しています。', 409);
        const waiting = wait;
        const resumed = coordinator.resume(owner, waiting);
        if (resumed.kind === 'refused')
          throw new StorageError('一括編集の操作を再開できません。', 409);
        wait = undefined;
        if (resumed.kind !== 'resumed') return failAction(failure('resume', resumed));
        try {
          withView(() => prepare());
          previewTurn = true;
          const value = await run(owner);
          previewTurn = false;
          withView(() => {});
          if (closed) {
            rewind();
            retire();
            throw new StorageError('一括編集の処理を終了しました。', 409);
          }
          if (exits(value)) retire();
          else park();
          return value;
        } catch (error) {
          previewTurn = false;
          if (ended) throw error;
          // Retiring a parked child can release the whole physical stack.
          if (!coordinator.activeEpoch(owner)) {
            ended = true;
            dispose();
            throw error;
          }
          if (error instanceof StorageError && !isTerminalHostError(error)) {
            park();
            throw error;
          }
          return failAction(error);
        }
      },
      dispose: () => {
        if (!ended) retire();
      },
    });
    const ending: SyncActionEnding = {
      rewind,
      close: (origin) => {
        closed = true;
        statementRollbackClose = origin === 'statement-rollback';
      },
      holdAfterDeleteVeto: () => {
        const closeOnly = closing;
        closed = false;
        return closeOnly;
      },
      log,
      hold: () => {
        if (!retainXf310 || fn.type !== 'XF310' || parent || closed || held)
          throw terminalHostError(new Error('Invalid sync XF310 registration.'));
        held = true;
        return lease;
      },
      isClosed: () => closed,
      isClosing: () => closing,
      onFault: (error) => {
        if (!isOrdinaryScriptFault(error)) throw error;
        rewind();
        rules!.signalOwnerClose(sublist ?? main, { origin: 'native-catch', error });
      },
      missing: (diagnostic) => {
        log(diagnostic);
        closed = true;
        if (sublist) sublistReply = 'ERROR';
        else {
          closing = true;
          rules!.mergeReturnMap({ RETURN_CODE: '01' });
          commitMissing = fn.type === 'XF300';
        }
      },
    };
    let value: T | undefined;
    try {
      value = run(db, rules, ending, prepared);
    } catch (error) {
      if (!isOrdinaryScriptFault(error)) throw error;
      ending.onFault(error);
    }
    if (value instanceof Promise)
      throw terminalHostError(new Error('Asynchronous sync read entry.'));
    withView(() => {});
    let result: SyncReadResult<T>;
    if (closed) {
      result = closedValue();
      if (commitMissing) {
        const closedResult = result;
        const settle = (
          outcome: ReturnType<typeof coordinator.checkpoint>,
        ): SyncReadClosed | SyncReadCloseConflict => {
          if (outcome.kind === 'merge-conflict') {
            return {
              kind: 'checkpoint-conflict',
              conflict: outcome,
              retry: () => {
                authorize(functionId);
                return settle(
                  coordinator.retryCheckpoint(owner, randomUUID(), outcome, (view) => {
                    assertView(view);
                    return true;
                  }),
                );
              },
            };
          }
          if (outcome.kind !== 'committed') {
            const error = failure('native close checkpoint', outcome);
            if (outcome.kind === 'terminal' && outcome.receipt)
              Object.assign(error, { receipt: outcome.receipt });
            throw error;
          }
          try {
            retire();
          } catch (error) {
            throw Object.assign(terminalHostError(error), { receipt: outcome.receipt });
          }
          return { ...closedResult, receipt: outcome.receipt };
        };
        withView(assertTransactionCheckpointAllowed);
        dispose(); // no guest reads or other fallible projection after the merge
        return settle(
          coordinator.checkpoint(owner, randomUUID(), {
            kind: 'native-automatic',
            decision: 'commit',
          }),
        );
      }
    } else {
      if (value === undefined)
        throw terminalHostError(new Error('Sync read finished without an outcome.'));
      result = { kind: 'read', value, diagnostics };
    }
    if (held && !closed) park();
    else retire();
    return result;
  } catch (cause) {
    held = false;
    if (
      (admissionRefusal ||
        inputRefusal ||
        (cause instanceof RuleScriptError &&
          syncReadProjectionErrors.has(cause) &&
          !isTerminalHostError(cause))) &&
      coordinator.activeEpoch(owner)
    ) {
      // Before guest dispatch, or a normal guest exception from isolated 4b serialization.
      retire();
      throw cause;
    }
    if (coordinator.activeEpoch(owner)) {
      const failed = coordinator.failOwner(owner, { kind: 'failed', cause });
      if (failed.kind === 'terminal' && failed.cleanup !== undefined)
        throw failure('discard', failed);
    }
    throw terminalHostError(cause);
  } finally {
    if (!held) dispose();
  }
}

export function withRules<T>(
  db: DatabaseSync,
  document: ModelDocument,
  fn: ModelFunction,
  run: (rules: RuleExecution) => T,
): T {
  const rules = new RuleExecution(db, document, fn.id);
  try {
    return run(rules);
  } finally {
    rules.close();
  }
}
