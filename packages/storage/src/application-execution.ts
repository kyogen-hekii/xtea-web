import {
  TableEvaluators,
  type EvaluatorProgramRequest,
  type EvaluatorRequest,
} from './application-table-evaluator';
import { ownerEvaluatorBoundary } from './application-evaluator-environment';
import { randomUUID } from 'node:crypto';
import {
  executionActivityScope,
  progressControl,
  yieldActivityProgress,
  recordActivityLine,
  type ExecutionActivity,
} from './execution-activity';
import { workspaceChooser, acceptWorkspaceChoice, workspaceSidecarPath } from './workspace-files';
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { newAsyncContext, type QuickJSContext, type QuickJSHandle } from 'quickjs-emscripten';
import {
  scriptDialogSchema,
  isHeaderTreeAction,
  parseTimerOption,
  timerOptionProblem,
  nextTimerTarget,
  validateInputFieldValue,
  promptTarget,
  promptCall,
  promptParameters,
  promptResult,
  recordPromptFunction,
  inputPromptCall,
  inputPromptParameters,
  applyInputPrompt,
  xf100SelectionMode,
  xf100ListsOnOpen,
  xf100ReturnTo,
  isLongTransfer,
  optionTokens,
  filterInitialValue,
  selectionReturn,
  selectionDetailParameters,
  multipleSelectionReturn,
  nullSelectionReturn,
  listButtons,
  listCallTarget,
  listLinkedCall,
  listLinkedParameters,
  listChildMessage,
  batchButtons,
  batchListsOnOpen,
  aggregateOperations,
  aggregateButtons,
  applyFormPrompt,
  detailKeyMapping,
  primaryKey,
  DEFAULT_LIST_PAGE_SIZE,
  sourceField,
  reportDefinition,
  type BatchDialog,
  type AppAggregate,
  type AppPage,
  type AggregateWrite,
  type AggregateAdditionInput,
  type AggregateAdditionDraft,
  type AggregateDialog,
  type AggregateRemovalApprovalDialog,
  type RetainedAggregateRemovalReply,
  type AppRecord,
  type ExecutionState,
  type TimerConsoleState,
  type ExecutionReply,
  type ModelDocument,
  type ModelFunction,
  type ScriptParameters,
  type ScriptDialog,
  type ModelField,
  type RecordValues,
} from '@xtea/model';
import {
  callGuestAsync,
  xf000Environment,
  type InitialReturnEdits,
} from './application-script-environment';
import { OwnerClose, OwnerCloseBridge, type OwnerCloseRoute } from './application-owner-close';
import type {
  ApplicationTransactionCoordinator,
  TransactionCheckpointAuthority,
  TransactionCheckpointOutcome,
  TransactionFault,
  TransactionOwner,
} from './application-transaction-coordinator';
import type {
  WorkspaceCommitReceipt,
  WorkspaceMergeConflict,
  WorkspaceEpoch,
} from './application-workspace-port';
import {
  authorizeConnection,
  authorizeGeneratedConnectionRead,
  authorizeGeneratedRead,
} from './connection-authorization';
import { operatorInputLimit } from './application-operator-input';
import { compatibleScript, xf000TimerProgram } from './application-script-syntax';
import { cooperativeScript } from './cooperative-script';
import {
  functionStartIssues,
  scriptFunctionsText,
  startScriptSource,
  xf000DynamicProgram,
} from './application-script-source';
import {
  bindOperatorStatementLog,
  dispatchTableOperator,
  executeTableOperator,
  operatorStatementTurn,
  type OperatorRequest,
  type OperatorStatementTurn,
  type TableOperatorConstruction,
  type TableOperatorConstructionRequest,
  type TableOperatorConstructionReceiver,
} from './application-table-operator';
import { formatStatementDiagnostic } from './application-statement-diagnostics';
import { missingReferenceValue } from './application-record-values';
import {
  HEADER_KEY_NOT_FOUND,
  headerKeyDialogFields,
  headerKeyFields,
  NullHeaderKey,
  validateHeaderKeyDialogValue,
} from './application-header-key-input';
import {
  bindSession,
  runtimeApplication,
  runtimeSession,
  sessionApi,
  admittedSessionRequest,
  writeBorrowedSystemVariant,
  restoreRuntimeSession,
  type RuntimeSession,
  type SessionNumberOperations,
} from './application-session';
import { copySessionTable } from './application-session-copy';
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
import { assertMainWrite, ReadOnlySubDbWrite } from './application-store';
import { PublicOperatorConstructionError } from './application-operator-sql';
import { ListReadSnapshot } from './application-list-read-snapshot';
import { saveFilterValues } from './application-filter-history';
import { SCRIPT_STEP_BUDGET_MS } from './script-budget';
import {
  assertExternalScriptClose,
  assertExternalScriptFunction,
  externalScriptInteraction,
  isExternalScriptInteraction,
} from './application-external-script';
import {
  applicationList,
  applicationListAsync,
  applicationBorrowedListAsync,
  type BorrowedListCursor,
  applicationBatchRows,
  applicationValidateBatchRows,
  applicationPersistBatchRow,
  applicationUpdateBorrowedBatch,
  BatchAfterWriteError,
  applicationFilterMetadata,
  currentApplicationRevision,
  withApplicationRevisionReader,
  orderApplicationRows,
  referenceOptions,
  RecordInvocation,
  HeaderInvocation,
  ReportStatementReadError,
  type UnloadedHeaderDialog,
  type HeaderTreeOffer,
  AggregateFrame,
  AggregateDeleteVeto,
  AggregateStorageWriteError,
  isAggregateCheckDiagnostic,
  loadAggregateAsync,
  loadBorrowedAggregateAsync,
  applicationFieldOptions,
  validateAggregateAdditionDraft,
  aggregateSqlChanges,
} from './application-runtime';
import { bindTransactionGuard, closeDatabase, endTransaction } from './sqlite';
import { numberingChanges, recoverNumbering } from './numbering-journal';
import {
  assertTransactionCheckpointAllowed,
  isTransactionCheckpointProhibited,
  isProvisionalRowAdmission,
  beginTransactionPreview,
  beginRejectedWriteTail,
  projectRetainedCheck,
} from './application-transaction-preview';
import {
  isOfferProjection,
  primitiveGuestString,
  projectOffer,
  readGuestError,
  RegisteredOfferProjection,
} from './application-offer-projection';
import { CheckList } from './application-check-list';
import { ProtectedFieldReadError } from './application-reference-table';
import {
  isRuleBodyError,
  ListReferReadError,
  RuleExecution,
  RuleScriptError,
  RuleFieldReadRefusal,
  RuleVMError,
  adapterTransferError,
  borrowedRuleSessionMethods,
} from './application-rule-execution';
import {
  consumeInitialMessage,
  SelectionInitialMessageError,
  validateReturnMap,
} from './application-argument-contracts';
import { installSqlReplay } from './application-sql-replay';
import {
  executeWorkspaceOperator,
  IndependentNativeException,
  isWorkspaceWrite,
} from './sqlite-workspace-image';
import {
  installIndependentOperators,
  installWorkspaceSqlReplay,
  isIndependentOperatorNativeException,
  type IndependentOperators,
} from './application-independent-operators';
import {
  hostReturnMap,
  publicExecutionResult,
  readCallWireParameters,
  type MapTransfer,
  type MapTransferRoots,
} from './application-map-transfer';
import { BatchNavigation, batchRowKey } from './application-batch-navigation';
import { aggregateRowAddition } from './application-row-addition';
import { applicationExcelOutput } from './application-excel-output';
import { guardHostAccess, regulatedSessionMethods } from './host-access';
import { fileOperatorMethods, scriptFileOperators } from './application-file-operators';
import {
  assertServiceSessionMethod,
  refuseServiceOperation,
  serviceFunction,
  serviceResult,
  type Xf000ServiceTurn,
} from './xf000-service';
import { resolveOutputAsset } from './runtime-output-assets';
import type { ExcelOutputInput } from '@xtea/model';
import {
  readReportRecord,
  readHeaderDetailReportBlock,
  readBorrowedReportBlock,
} from './application-runtime';
import { headerDetailReportDefinition } from '@xtea/model';
import { runtimePreparation } from './application-preparation';
import {
  headerDetailReportCaption,
  headerDetailReportTable,
} from './application-header-detail-report';
import { readAssets } from './project-assets';
import { renderReportPdf, type ReportBodyBlock } from './application-report-pdf';
import { reportTextResolver, type ReportAdapters } from './application-report-text';
import { defaultReportAdapters } from './application-report-adapters';

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

/** Distinguish a poisoned read VM from input rejection or an action's child error. */
class SelectionReadError extends Error {
  constructor(
    error: unknown,
    readonly snapshot?: ReturnType<RuleExecution['finalizeReportReturn']>,
  ) {
    super(error instanceof Error ? error.message : String(error), { cause: error });
  }
}

/** Bound each message and count complete lines lost outside the retained prefix. */
function boundedConsoleText(text: string) {
  const max = 16_384;
  if (text.length <= max) return { text, omittedLines: 0 };
  let omittedLines = 0;
  for (let index = max; index < text.length; index++)
    if (text.charCodeAt(index) === 10) omittedLines++;
  return { text: text.slice(0, max) + ` [${text.length - max} characters omitted]`, omittedLines };
}

type ReportOutput = {
  id: string;
  name: string;
  mime: 'application/pdf';
  bytes: Uint8Array;
  reportFunction: { id: string; name: string };
  warnings?: string[];
};
type ConsoleSchedule = NonNullable<NonNullable<ExecutionState['console']>['schedule']>;
type SuspendedConsole = { console: NonNullable<ExecutionState['console']> };
/** Optional scheduler policy overrides, primarily for deterministic limit tests. */
export type TimerExecutionLimits = { operations?: number; stepMs?: number; lines?: number };
/** Host-only lifecycle barriers; these are never request-supplied permissions. */
export type ExecutionAuthorizationPhase =
  | 'dispatch'
  | 'reply'
  | 'presentation'
  | 'commit'
  | 'output'
  | 'timer';
/** Host-only live frame events; never serialized into an execution response. */
export type ExecutionFrame = { functionId: string; frameId: string; depth: number };
export type ExecutionFrameObserver = {
  enter: (frame: ExecutionFrame) => void;
  leave: (frame: ExecutionFrame) => void;
};

function readXf000Snapshot(
  db: DatabaseSync | undefined,
  vm: QuickJSContext,
  command: (action: string) => QuickJSHandle,
  updates: readonly string[],
  projection?: RegisteredOfferProjection,
) {
  const read = () => {
    for (const update of updates) if (update) command(update).dispose();
    using result = command('result');
    return JSON.parse(primitiveGuestString(vm, result));
  };
  if (projection) return projection.run(read);
  if (!db) throw terminalHostError(new Error('Missing XF000 snapshot registration.'));
  return projectOffer(db, read);
}

type BorrowedXf000Bridges = Readonly<{
  session: QuickJSHandle;
  dynamic: QuickJSHandle;
  control: QuickJSHandle;
  dispatch: QuickJSHandle;
  independentSessionOperators?: boolean;
  workspaceReplay?: boolean;
  publicRaw?: boolean;
  evaluator?: Readonly<{ request: QuickJSHandle; compile: QuickJSHandle }>;
}>;

/** The XF000 VM bootstrap is also a private host construction seam. No ScriptExecution
 * entry configures owner-close yet; the harness can exercise it without a legacy root run. */
export function createXf000VmOwner(
  vm: QuickJSContext,
  functionId: string,
  methods: string[],
  parameters: ScriptParameters,
  transfer: MapTransfer | undefined,
  bridges: readonly QuickJSHandle[],
  unwrap: (result: ReturnType<QuickJSContext['evalCode']>, label: string) => QuickJSHandle,
  route?: OwnerCloseRoute & {
    projection?: RegisteredOfferProjection | (() => RegisteredOfferProjection | undefined);
  },
  replay?: Readonly<{
    db: DatabaseSync;
    document: ModelDocument;
    evaluators: TableEvaluators;
    turn: Parameters<typeof installSqlReplay>[5];
    statementTurn?: Parameters<typeof installSqlReplay>[6];
  }>,
  borrowed?: BorrowedXf000Bridges,
) {
  const boundOwner = route?.receiver();
  const projection = () =>
    typeof route?.projection === 'function' ? route.projection() : route?.projection;
  if (
    borrowed &&
    (boundOwner?.kind !== 'XF000' ||
      !boundOwner.transaction ||
      !route?.withConnection ||
      !projection() ||
      replay)
  )
    throw new OwnerTurnInvariantError(
      'registration',
      'Invalid borrowed XF000 bridge registration.',
    );
  projection()?.assertReceiver(boundOwner, route?.db);
  const receiver = () => {
    const live = route?.receiver();
    if (live !== boundOwner || (live && live.kind !== 'XF000'))
      throw new OwnerTurnInvariantError('receiver', 'Owner close: incorrect XF000 receiver.');
    return live;
  };
  const rememberFailure = (error: Error) => {
    const failure = projection()?.poison(error) ?? error;
    route?.rememberFailure(failure);
    return failure;
  };
  const close =
    route &&
    new OwnerCloseBridge(vm, {
      ...route,
      serialization: () => projection()?.serializing === true || route.serialization?.() === true,
      failure: () => projection()?.failure ?? route.failure?.(),
      rememberFailure,
      guard: (signal) => {
        route.guard(signal);
        // The borrowed connection check is itself within coordinator.manual.
        // Do not try to open a second use of the same lease from inside it.
        if (!route.withConnection) projection()?.authorize();
      },
      receiver,
    });
  let command: QuickJSHandle | undefined;
  const privateBridges: QuickJSHandle[] = [];
  try {
    const refuse = (operation: string): never => {
      const existing = projection()?.failure ?? route?.failure?.();
      const error =
        existing ??
        (projection()?.serializing
          ? terminalHostError(new Error('Webの画面表示中は実行できません: ' + operation))
          : new OwnerTurnInvariantError(
              'registration',
              'Owner close: registered XF000 bridge required: ' + operation,
            ));
      throw rememberFailure(error);
    };
    const own = (handle: QuickJSHandle) => {
      privateBridges.push(handle);
      return handle;
    };
    // Both mint and already issued replay callbacks must pass the construction
    // policy. The private path never captures the caller's legacy replay turn.
    if (replay)
      installSqlReplay(
        vm,
        replay.db,
        replay.document,
        functionId,
        replay.evaluators,
        route ? () => refuse('SQL replay') : replay.turn,
        route ? undefined : replay.statementTurn,
      );
    else if (route) {
      if (!borrowed?.workspaceReplay)
        for (const name of ['__mintEvaluatorSql', '__mintNamedSql'])
          vm.setProp(vm.global, name, own(vm.newFunction(name, () => refuse('SQL replay'))));
    } else throw new Error('Missing XF000 SQL replay registration.');

    const setters = [...bridges];
    if (route) {
      if (setters.length !== 9) throw new Error('Incorrect private XF000 bridge set.');
      for (const [index, name] of [
        [0, 'Session'],
        [2, 'Evaluator'],
        [3, 'Evaluator compile'],
        [4, 'executeScript'],
        [5, 'control'],
        [8, 'Evaluator recovery'],
      ] as const)
        setters[index] = own(vm.newFunction(name, () => refuse(name)));
      // The private probe cannot use legacy dispatch. Each ported bridge
      // requires an explicit binding to this borrowed owner.
      if (borrowed) {
        setters[0] = borrowed.session;
        setters[4] = borrowed.dynamic;
        setters[5] = borrowed.control;
        if (borrowed.evaluator) {
          setters[2] = borrowed.evaluator.request;
          setters[3] = borrowed.evaluator.compile;
        }
      }
      setters[1] = own(
        vm.newFunction('__table', (request) => {
          // 4b registers only this synchronous dispatch, on the scratch image.
          const registered = projection();
          if (!registered?.serializing) return refuse('TableOperator');
          try {
            registered.assertReceiver(receiver());
            const input = JSON.parse(primitiveGuestString(vm, request)) as OperatorRequest;
            return vm.newString(JSON.stringify(registered.table(input, functionId) ?? null));
          } catch (cause) {
            throw rememberFailure(terminalHostError(cause));
          }
        }),
      );
      if (projection()) {
        setters[6] = own(
          vm.newFunction('__refuseGuestTransport', (detail) => {
            return refuse('transport: ' + primitiveGuestString(vm, detail));
          }),
        );
        setters[7] = own(
          vm.newFunction('__adapterRefusal', (error) => {
            rememberFailure(terminalHostError(adapterTransferError(vm, error)));
          }),
        );
      }
    }
    using factory = unwrap(
      vm.evalCode(
        xf000Environment(
          functionId,
          methods,
          parameters,
          transfer,
          !!close,
          !!borrowed,
          !!borrowed?.evaluator,
          !!borrowed?.independentSessionOperators,
          !!borrowed?.workspaceReplay,
          !!borrowed?.publicRaw,
        ),
      ),
      'environment',
    );
    using setter = close?.createFunction(boundOwner);
    using refuseSessionTableOperator =
      close &&
      vm.newFunction('__refuseSessionTableOperator', () => {
        const failure = projection()?.failure ?? route?.failure?.();
        if (failure) throw rememberFailure(failure);
        // A projection must not acquire an independent connection, even to
        // classify a constructor or coerce an argument. Live registered turns
        // instead go through the independent Session bridge.
        const registered = projection();
        if (borrowed && registered && !registered.serializing) return;
        return refuse('Session TableOperator factory');
      });
    command = unwrap(
      vm.callFunction(factory, vm.global, [
        ...setters,
        ...(setter ? [setter, refuseSessionTableOperator!] : []),
        ...(borrowed ? [borrowed.dispatch] : []),
      ]),
      'environment',
    );
    if (close) {
      using action = vm.newString('ownerCloseMapWriter');
      close.bindMapWriter(unwrap(vm.callFunction(command, vm.undefined, action), 'environment'));
    }
    const snapshot =
      route?.projection &&
      ((...updates: string[]) => {
        const registered = projection();
        if (!registered) return refuse('snapshot outside its turn');
        registered.assertReceiver(receiver());
        const failure = route.failure?.();
        if (failure) throw registered.poison(failure);
        return readXf000Snapshot(
          route.db,
          vm,
          (action) => {
            using name = vm.newString(action);
            const result = vm.callFunction(command!, vm.undefined, name);
            // Some transport callbacks report failures without throwing. Refuse
            // in this same snapshot, even if the getter caught the guest error.
            const failure = registered.failure ?? route.failure?.();
            if (failure) {
              (result.error ?? result.value).dispose();
              throw registered.poison(failure);
            }
            return unwrap(result, action);
          },
          updates,
          registered,
        );
      });
    return { command, close, snapshot };
  } catch (error) {
    command?.dispose();
    close?.dispose();
    throw error;
  } finally {
    for (const handle of privateBridges) handle.dispose();
  }
}

type BorrowedReturn = {
  parameters: ScriptParameters;
  returnMap: ScriptParameters;
  graph: MapTransfer;
  normalErrorReturn: boolean;
  caughtScriptError?: string;
  reportFault?: string;
  reportFaultOutputId?: string;
  reportFaultPath?: 'helper' | 'resumed-helper-without-return' | 'execute' | 'resumed-execute';
  aggregateSaved?: true;
  aggregateKey?: RecordValues;
};

type BorrowedTimerWrites = {
  dirty: boolean;
  parent?: BorrowedTimerWrites;
  state: BorrowedTimerState;
};
type BorrowedTimerState = {
  markers: Set<BorrowedTimerWrites>;
  snapshots: Set<BorrowedTimerSnapshot>;
};
type BorrowedTimerSnapshot = {
  active: boolean;
  state?: BorrowedTimerState;
  markers: Map<BorrowedTimerWrites, boolean>;
};
type BorrowedFrame = Readonly<{
  id: string;
  owner: TransactionOwner;
  functionId: string;
  depth: number;
  timerWrites?: BorrowedTimerWrites;
  /** A retained CHECK cannot rebind its live field VM to another SQLite connection yet. */
  checkView?: DatabaseSync;
  /** XF000 admission pins the view's statement policy, including its absence. */
  statements?: Readonly<{ turn?: OperatorStatementTurn }>;
  rootCancellationScope?: true;
  inputExchange?: true;
}>;
type RetainedCheckControls = Readonly<{
  validateAggregate: (frame: AggregateFrame, input: AggregateWrite) => Promise<void>;
  callXf000: (
    functionId: string,
    parameters?: ScriptParameters,
    transfer?: MapTransfer,
  ) => Promise<BorrowedReturn>;
  commit: () => Promise<void>;
  rewind: () => void;
}>;
type RetainedCheckProgram<T> = Readonly<{
  /** XF110 supplies the main flag, not the SubList reply; never derive it from a Map. */
  isClosing: () => boolean;
  validate: (controls: RetainedCheckControls) => Promise<void>;
  offer: () => T;
}>;
type RetainedCheckResult<T> =
  | { kind: 'checked'; offer: T }
  | { kind: 'closed'; result: BorrowedReturn }
  | { kind: 'refused'; error: StorageError };
type RetainedAggregateEdit =
  | { kind: 'addition'; input: AggregateAdditionInput }
  | {
      kind: 'preview';
      action: 'aggregateRow' | 'aggregateRowPrepare' | 'aggregateRowDiscard';
      row: NonNullable<ExecutionReply['row']>;
      draft: AggregateWrite;
    };
export type RetainedAggregateAction =
  | RetainedAggregateEdit
  | { kind: 'save'; input: () => AggregateWrite }
  | {
      kind: 'check';
      gridDraft?: true;
      input: () => { aggregate: AggregateWrite; removeNewRows?: number[] };
    }
  | { kind: 'delete'; input: () => AggregateWrite; confirm?: () => Promise<boolean> }
  | { kind: 'reload' }
  | {
      kind: 'remove';
      source?: string;
      input: () => { aggregate: AggregateWrite; rowIndex: number };
    }
  | {
      kind: 'stage-removal';
      input: () => { aggregate: AggregateWrite; rowIndex: number };
    }
  | { kind: 'exit' }
  | { kind: 'menu' }
  | { kind: 'after-veto'; operation: string };
type RetainedAggregateActionResult =
  | { kind: 'closed'; result: BorrowedReturn }
  | { kind: 'declined' }
  | { kind: 'reloaded'; offer: AppAggregate }
  | { kind: 'refused'; error: StorageError }
  | {
      kind: 'removal';
      approved: boolean;
      offer: AppAggregate;
      input: AggregateWrite;
      error?: StorageError;
    }
  | { kind: 'vetoed'; error: AggregateDeleteVeto; closeOnly: boolean; offer: AppAggregate };

type RegisterRetainedCheck = (
  main: OwnerClose,
  sublist?: OwnerClose,
) => Readonly<{
  rules: RuleExecution;
  run: <T>(program: RetainedCheckProgram<T>) => Promise<RetainedCheckResult<T>>;
  retainAggregate: (
    frame: AggregateFrame,
    isClosing: () => boolean,
    reload?: (frame: AggregateFrame) => Promise<AggregateFrame | BorrowedReturn>,
  ) => (
    action: Exclude<RetainedAggregateAction, RetainedAggregateEdit>,
  ) => Promise<RetainedAggregateActionResult>;
  close: () => void;
}>;
type BorrowedConsoleMode = 'console' | 'now' | 'schedule';
type BorrowedConsoleClock = Readonly<{ now: () => number; timeZone: string }>;
type BorrowedTimerAction =
  | Readonly<{
      kind: 'start';
      time?: string;
      repeat?: boolean;
      runNow?: boolean;
      runOnOffDays?: boolean;
    }>
  | Readonly<{ kind: 'due'; generation: number; target: number }>
  | Readonly<{ kind: 'stop' | 'exit' | 'menu' | 'window' }>;

/** Test-port presentation/transport, never a public execution reply. The
 * offer object identifies an exact console and step, not a function ID. */
export type BorrowedConsoleOffer = Readonly<{
  id: string;
  functionId: string;
  stepId: string;
  mode: BorrowedConsoleMode;
  title: string;
  visible: boolean;
  executed: boolean;
  canStart: boolean;
  lines: readonly string[];
  schedule?: Readonly<ConsoleSchedule>;
}>;
type BorrowedConsole = {
  mode: BorrowedConsoleMode;
  clock: BorrowedConsoleClock;
  modal: ReturnType<typeof deferred<BorrowedReturn>>;
  calendar: Pick<RuntimeSession, 'calendarConfigured' | 'offDates'>;
  visible: boolean;
  executed: boolean;
  canStart: boolean;
  lines: { text: string; display: string }[];
  omitted: number;
  schedule?: ConsoleSchedule;
};
type TimerStep = Readonly<{ action: BorrowedTimerAction; schedule?: ConsoleSchedule }>;
/** Host-only wait registration. The offer stays stable when an idle console
 * lends its turn; the port's retained epoch does not. */
type ConsoleWait = { frame: BorrowedFrame; stepId: string; epoch?: WorkspaceEpoch };
type ParkedConsole = Readonly<{
  offer: BorrowedConsoleOffer;
  wait?: ConsoleWait;
  prepare: (action: BorrowedTimerAction) => TimerStep;
  admit: (lender?: ConsoleWait) => Error | undefined;
  next: ReturnType<typeof deferred<TimerStep | undefined>>;
}>;
type BorrowedChildAdapter = (
  fn: ModelFunction,
  frame: BorrowedFrame,
  parameters: ScriptParameters,
  transfer: MapTransfer | undefined,
  registerRetainedCheck: RegisterRetainedCheck,
) => BorrowedReturn | Promise<BorrowedReturn>;
type BorrowedControl = { action: string; args: unknown[] };
type SelectionQuery = Omit<
  Parameters<typeof applicationList>[2],
  'readSnapshot' | 'initialFilters' | 'parameters' | 'pagedRead'
>;
type BorrowedSelectionReply =
  | {
      action: 'search';
      operationId: string;
      query: SelectionQuery;
      deferAuto?: boolean;
      selections?: NonNullable<ExecutionReply['selections']>;
    }
  | { action: 'prompt'; source: string; values: ScriptParameters }
  | { action: 'rows'; rows: NonNullable<ExecutionReply['selections']> }
  | { action: 'null' }
  | { action: 'select'; key: RecordValues; revision: string }
  | { action: 'batchPrompt'; source: string; values: ScriptParameters }
  | { action: 'selectionPrompt'; source: string; values: ScriptParameters }
  | { action: 'batchSelect'; delta: NonNullable<ExecutionReply['selectionDelta']> }
  | { action: 'batchSelection'; rows: NonNullable<ExecutionReply['selections']> }
  | { action: 'batch'; rows: Pick<AppRecord, 'key' | 'revision'>[] }
  | {
      action: 'link';
      source: string;
      selection: NonNullable<ExecutionReply['selection']>;
      selections?: NonNullable<ExecutionReply['selections']>;
      values: ScriptParameters;
    }
  | {
      action: 'button';
      source: string;
      selections?: NonNullable<ExecutionReply['selections']>;
      values: ScriptParameters;
    }
  | { action: 'close'; menu?: boolean };

type BorrowedBatchRegistration = Readonly<{
  presentMain?: boolean;
  supports?: (fn: ModelFunction) => boolean;
  present: (offer: {
    stepId: string;
    dialog: BatchDialog;
  }) => Promise<ExecutionReply & { operationId: string }>;
  /** Host-only native main flag observation; never taken from a SubList reply or Map. */
  mainIsClosing?: () => boolean;
}>;

export type BorrowedRecordReference = Readonly<{
  page: (query: NonNullable<ExecutionReply['query']>) => AppPage;
  admit: (selection: NonNullable<ExecutionReply['selection']>) => AppRecord;
}>;

type BorrowedSelectionTurn = Readonly<{
  functionId: string;
  stepId: string;
  phase: 'initial-read-more' | 'main' | 'read-failure';
  initialQueryPending?: boolean;
  scopedReadRefusal?: string;
  metadata: ReturnType<typeof applicationFilterMetadata>;
  page?: ReturnType<typeof applicationList>;
  /** Host-only accumulated rows, when the displayed page is a slice. */
  loadedPage?: ReturnType<typeof applicationList>;
  query?: SelectionQuery;
  filterDraft?: RecordValues;
  selected?: NonNullable<ExecutionReply['selections']>;
  batchMain?: { query?: SelectionQuery; selected: NonNullable<ExecutionReply['selections']> };
  message?: string;
  diagnostic?: string;
  selectable: readonly Pick<AppRecord, 'key' | 'revision'>[];
  autoSelection?: Pick<AppRecord, 'key' | 'revision'>;
  /** The HTTP query must capture its page before consuming auto-selection. */
  deliverQueryAuto?: boolean;
}>;
type BorrowedRequest =
  | { action: 'construct'; request: TableOperatorConstructionRequest }
  | { action: 'execute'; receiver: TableOperatorConstructionReceiver; request: OperatorRequest }
  | { action: 'order'; length: number }
  | { action: 'routeClose' | 'latch' | 'dispatchCatch' };

function validateHeaderReadReply<T extends ExecutionReply>(
  dialog: Extract<ScriptDialog, { kind: 'headerRead' }>,
  input: T,
): T {
  if (
    input.action ||
    input.source ||
    input.query ||
    input.selection ||
    input.selections ||
    input.checked ||
    Object.keys(input.values).some((key) => !['nextRow', 'countUnit'].includes(key))
  )
    throw new StorageError('追加読取の返信が不正です。', 422);
  if (input.cancel) return input;
  if (![0, 1, 2].includes(input.choice ?? -1))
    throw new StorageError('追加読取の方法を選んでください。', 422);
  const values = { ...input.values };
  for (const key of ['nextRow', 'countUnit'] as const) {
    const value = input.values[key] ?? dialog[key];
    if (
      !/^[+-]?\d+$/.test(String(value)) ||
      Number(value) < -2147483648 ||
      Number(value) > 2147483647
    )
      throw new StorageError('追加読取には整数を指定してください。', 422);
    values[key] = String(value);
  }
  if (input.choice !== 1 && Number(values.nextRow) !== dialog.nextRow)
    throw new StorageError('続きの読取位置は変更できません。', 409);
  return { ...input, values };
}

function validateBorrowedScriptReply(
  dialog: ScriptDialog & { kind: 'option' | 'input' },
  input: ExecutionReply,
): ExecutionReply {
  const fields = new Map(dialog.fields.map((field) => [field.key, field]));
  const invalid = () => {
    throw new StorageError('この画面では実行できない操作です。', 422);
  };
  const allowed = new Set([
    'stepId',
    'cancel',
    'values',
    ...(dialog.kind === 'option' ? ['choice'] : ['inputItems', 'action', 'source']),
  ]);
  if (Object.keys(input).some((key) => !allowed.has(key))) return invalid();
  if (dialog.kind === 'option') {
    if (
      Object.keys(input.values).length ||
      (input.cancel
        ? input.choice !== undefined
        : !Number.isInteger(input.choice) ||
          input.choice! < 0 ||
          input.choice! >= dialog.options.length)
    )
      return invalid();
    return input;
  }
  if (input.action === 'inputPrompt') {
    const field = fields.get(input.source ?? '');
    if (
      !field?.prompt ||
      field.promptDiagnostic ||
      !field.editable ||
      field.area === -1 ||
      input.cancel
    )
      return invalid();
  } else if (input.action || input.source !== undefined) return invalid();
  const supplied = { ...input.values };
  for (const [key, index] of Object.entries(input.inputItems ?? {})) {
    const field = fields.get(key);
    if (
      !field ||
      field.type !== 'LISTBOX' ||
      !Number.isInteger(index) ||
      index < -1 ||
      index >= field.items.length ||
      (index === -1 && field.items.length)
    )
      return invalid();
    const item = index < 0 ? null : field.items[index]!.value;
    const current =
      field.itemIndex ??
      field.items.findIndex(({ value }) => isDeepStrictEqual(value, field.value));
    if ((!field.editable || field.area === -1) && current !== index) return invalid();
    if (Object.hasOwn(supplied, key) && !isDeepStrictEqual(supplied[key], item)) return invalid();
    supplied[key] = item;
  }
  for (const [key, value] of Object.entries(supplied)) {
    const field = fields.get(key);
    if (
      !field ||
      ((!field.editable || field.area === -1) && !isDeepStrictEqual(value, field.value))
    )
      return invalid();
  }
  const values = Object.fromEntries(
    dialog.fields.map((field) => {
      try {
        return [
          field.key,
          field.editable && field.area !== -1
            ? validateInputFieldValue(
                field,
                Object.hasOwn(supplied, field.key) ? supplied[field.key] : field.value,
                input.cancel,
              )
            : field.value,
        ];
      } catch (error) {
        throw new StorageError((error as Error).message, 422, field.key);
      }
    }),
  );
  return { ...input, values };
}

export type BorrowedXf000Options = Readonly<{
  workspace?: true;
  /** Acknowledge host cancellation at a safe cooperative boundary. */
  acknowledgeCancellation?: () => boolean;
  publicRaw?: true;
  externalScript?: boolean;
  document: ModelDocument;
  coordinator: ApplicationTransactionCoordinator<DatabaseSync>;
  parent?: TransactionOwner;
  independentOperators?: IndependentOperators;
  classifyOperator: (
    view: DatabaseSync,
    document: ModelDocument,
    request: TableOperatorConstructionRequest,
  ) => TableOperatorConstruction;
  /** Explicit host registration for XF100/XF110 main. No production dialog or /query caller. */
  selection?: (turn: BorrowedSelectionTurn) => Promise<BorrowedSelectionReply>;
  /** The retained HTTP list delivers an initial read failure on the first query/reply. */
  retainInitialSelectionFault?: true;
  /** Host-only report owner admission; never selected by ScriptExecution. */
  reports?: true;
  dialog?: (turn: {
    stepId: string;
    dialog: ScriptDialog & { kind: 'input' | 'option' | 'checklist' | 'workspaceFile' };
    admit: (reply: ExecutionReply) => ExecutionReply;
    chooserNavigation?: (field: string, folder: string, filter?: number) => void;
  }) => Promise<ExecutionReply>;
  /** Explicit host registration for the retained XF300 owner (direct or nested). */
  header?: (
    turn: Readonly<{
      stepId: string;
      dialog: Exclude<ScriptDialog, { kind: 'unloaded-after-catch' }> | UnloadedHeaderDialog;
      tree?: readonly HeaderTreeOffer[];
      admit: (reply: ExecutionReply) => ExecutionReply;
    }>,
  ) => Promise<ExecutionReply & { treeNode?: string; menu?: boolean }>;
  /** 5a's private retained record transport. No ScriptExecution or route uses it. */
  record?: (
    turn: Readonly<{
      stepId: string;
      dialog: ScriptDialog;
      refusal?: string;
      reference?: BorrowedRecordReference;
    }>,
  ) => Promise<ExecutionReply & { menu?: boolean }>;
  aggregate?: (turn: {
    stepId: string;
    dialog: AggregateDialog;
  }) => Promise<RetainedAggregateAction>;
  assertAggregateOffer?: (rows: readonly { table: string; key: RecordValues }[]) => void;
  aggregateGridDrafts?: true;
  /** 6b's private retained edit transport, registered independently of main reads. */
  batch?: BorrowedBatchRegistration;
  reserveRecordNumbers?: (functionId: string) => RecordValues;
  reserveBatchNumbers?: (functionId: string) => RecordValues;
  getNextNumber?: (numberId: unknown) => string;
  sessionNumbers?: SessionNumberOperations;
  /** Later owner stages register their borrowed frame handlers. Never fall back to ScriptExecution. */
  childAdapters?: Readonly<
    Partial<Record<Exclude<ModelFunction['type'], 'XF000'>, BorrowedChildAdapter>>
  >;
  /** Host-only clock/due transport. A borrowed graph without it cannot open a timer. */
  consoleClock?: BorrowedConsoleClock;
  /** Bind the latest Session state only after a dormant timer acquires a new root right. */
  bindDetachedTimer?: (view: DatabaseSync) => void;
  bindRoot?: (view: DatabaseSync) => void;
  receiptAccepted?: (receipt: WorkspaceCommitReceipt) => void;
  frameObserver?: ExecutionFrameObserver;
  activity?: () => ExecutionActivity | undefined;
  nativeFunctionCloseObserver?: NativeFunctionCloseObserver;
  /** Same dispatch check when it is solely the host's bound root identity guard. */
  generatedListReadGuard?: () => void;
  /** Trusted admission/revocation check. Retry also requires resolution authority for this conflict. */
  authorize: (
    phase: 'dispatch' | 'commit' | 'retry' | 'replay' | 'timer' | 'approval',
    functionId: string,
    conflict?: WorkspaceMergeConflict,
  ) => void;
}>;

type BorrowedTurnOutcome =
  | { kind: 'returned'; result: BorrowedReturn }
  | { kind: 'console'; console: BorrowedConsoleOffer }
  | { kind: 'timer-finished'; consoleId: string }
  | {
      kind: 'removal-approval';
      pending: { stepId: string; dialog: AggregateRemovalApprovalDialog };
    }
  | { kind: 'merge-conflict'; conflict: WorkspaceMergeConflict; message: string }
  | { kind: 'failed'; error: Error };

export type BorrowedXf000Outcome = Readonly<BorrowedTurnOutcome> & {
  readonly diagnostics: readonly string[];
  readonly logs: readonly string[];
  readonly receipts: readonly WorkspaceCommitReceipt[];
};

type BorrowedDelivery = Readonly<{
  outcome: BorrowedXf000Outcome;
  functions: readonly string[];
  conflictFunction?: string;
}>;

type ParkedXf000Checkpoint = {
  frame: BorrowedFrame;
  conflict: WorkspaceMergeConflict;
  continuation: ReturnType<typeof deferred<void>>;
};

/** Only a source-level Session dispatch exception may take XF000.callFunction's local catch. */
export class NativeFunctionDispatchError extends Error {}

const borrowedSessionMethods = borrowedRuleSessionMethods;

const invalidBorrowedControl = (receiver: string, action: string) =>
  new OwnerTurnInvariantError('protocol', `Invalid ${receiver} control action: ${action}`);

/** Private XF000 owner turns. Neither ScriptExecution nor any store/HTTP entry
 * constructs this graph. The coordinator owns rights/epochs; the live VM stack
 * owns the continuation. A modal return may leave a dormant timer VM but
 * never an active borrow, and does not end the Session. */
const workspaceCheckLists = new WeakMap<object, CheckList>();

export class BorrowedXf000Execution {
  readonly #options: BorrowedXf000Options;
  readonly #initial = deferred<BorrowedDelivery>();
  readonly #finished = deferred<BorrowedXf000Outcome>();
  #next = this.#initial;
  #started = false;
  #listChild = false;
  #rootFinished = false;
  #parked?: ParkedXf000Checkpoint;
  #removalApproval?: Readonly<{
    frame: BorrowedFrame;
    step: { stepId: string; approvalId: string; revision: string; epoch: WorkspaceEpoch };
    current: () => boolean;
    assertFresh?: () => void;
    continuation: ReturnType<typeof deferred<boolean>>;
  }>;
  #consoles = new Map<string, ParkedConsole>();
  readonly #consoleTasks = new Set<Promise<void>>();
  #retiringConsoles = false;
  #retiredCheckpoint?: TransactionOwner;
  #consoleReplies = new Map<
    BorrowedConsoleOffer,
    { action: BorrowedTimerAction; result: Promise<BorrowedDelivery> }
  >();
  // A returned Map can incorporate an adopted child Map, and the common
  // logs/receipts can include earlier owners. Snapshot the contributor set at
  // emission, not at replay (when more children may have run).
  readonly #contentFunctions = new Set<string>();
  #timerGeneration = 0;
  #retries = new Map<
    string,
    {
      frame: BorrowedFrame;
      conflict: WorkspaceMergeConflict;
      result: Promise<BorrowedDelivery>;
    }
  >();
  #failure?: Error;
  #cleanupFailure?: Error;
  #incompleteRetirementFailure?: Error;
  #operations = 0;
  #diagnostics: string[] = [];
  #logs: string[] = [];
  #receipts: WorkspaceCommitReceipt[] = [];
  #preparedWriteReturns = new WeakMap<object, string>();
  readonly #reportOutputs = new Map<
    string,
    {
      output: ReportOutput;
      settlement: 'checkpoint' | 'return-only';
      /** Only for resumed helper faults; true if FILE_NAME predated recovery. */
      hadFilenameAtFault?: boolean;
    }
  >();
  #hideReportOutputs = false;

  #discardUnreceiptedReports(discard: (id: string) => boolean) {
    const durable = new Set(this.#receipts.flatMap(({ outputIds }) => outputIds));
    for (const id of this.#reportOutputs.keys())
      if (!durable.has(id) && discard(id)) this.#reportOutputs.delete(id);
  }
  /** A prompt reports an actual child fault to the component, not the helper's
   * renderable Map99/PDF to a script caller. Authored 99 remains a normal Map. */
  #assertPromptReturned(child: BorrowedReturn) {
    if (child.reportFaultOutputId)
      this.#discardUnreceiptedReports((id) => id === child.reportFaultOutputId);
    const fault = child.reportFault ?? child.caughtScriptError;
    if (fault) throw new NativeFunctionDispatchError(fault);
  }

  readonly #parameters: ScriptParameters;

  reportOutputMetadata(): NonNullable<ExecutionState['outputs']> {
    if (this.#hideReportOutputs) return [];
    return [...this.#reportOutputs.values()].map(({ output: { bytes, ...output } }) => ({
      ...output,
      size: bytes.length,
    }));
  }

  releaseReportOutputs() {
    this.#reportOutputs.clear();
  }

  reportOutput(id: string) {
    this.#options.authorize('replay', this.functionId);
    for (const fn of this.#contentFunctions) this.#options.authorize('replay', fn);
    const artifact = this.#reportOutputs.get(id);
    return artifact && structuredClone(artifact.output);
  }

  constructor(
    options: BorrowedXf000Options,
    private readonly functionId: string,
    parameters: ScriptParameters = {},
  ) {
    this.#options = Object.freeze({
      ...options,
      consoleClock: options.consoleClock && Object.freeze({ ...options.consoleClock }),
      childAdapters: Object.freeze({ ...options.childAdapters }),
      batch: options.batch && Object.freeze({ ...options.batch }),
    });
    this.#parameters = readCallWireParameters(parameters);
  }

  start() {
    if (this.#started) this.#options.authorize('replay', this.functionId);
    else {
      this.#started = true;
      void this.#run();
    }
    return this.#deliver(this.#initial.promise, this.functionId);
  }

  /** Trusted 7b child handoff. The coordinator authenticates the live parent
   * token; no public execution/HTTP request can supply it. */
  async startFromList(parent: TransactionOwner, functionId: string, transfer?: MapTransfer) {
    if (this.#started || !this.#options.coordinator.activeEpoch(parent))
      throw terminalHostError(new Error('Invalid list child handoff.'));
    this.#started = true;
    this.#listChild = true;
    const result = await this.#invoke(
      this.functionId,
      () => this.#parameters,
      { id: randomUUID(), owner: parent, functionId, depth: 0 },
      transfer,
    );
    for (const id of this.#contentFunctions) this.#options.authorize('replay', id);
    return result;
  }

  #deliver(
    pending: Promise<BorrowedDelivery>,
    functionId: string,
    requestConflict?: WorkspaceMergeConflict,
  ) {
    return pending.then(({ outcome, functions, conflictFunction }) => {
      const { authorize } = this.#options;
      // Delivery is separately authorized, even when the request was admitted
      // before a revoke. Denying the reader does not poison or resume the VM.
      if (requestConflict) authorize('replay', functionId, requestConflict);
      const ids = new Set([functionId, ...functions]);
      for (const id of ids)
        authorize(
          'replay',
          id,
          outcome.kind === 'merge-conflict' && id === conflictFunction
            ? outcome.conflict
            : undefined,
        );
      return outcome;
    });
  }

  readonly #visibleConsoles = new Map<string, { fn: ModelFunction; console: BorrowedConsole }>();
  #closedConsole?: TimerConsoleState;
  #closedConsoleError?: string;
  #consoleProcessOmitted = 0;
  #archivedConsoleLines: string[] = [];
  #archivedConsoleOmitted = 0;

  recordOutputWarnings(warnings: readonly string[]) {
    let changed = false;
    for (const warning of warnings) {
      if (this.#logs.includes(warning)) continue;
      this.#logs.push(warning);
      if (this.#logs.length > 200) this.#logs.shift();
      changed = true;
    }
    return changed;
  }

  errorDiagnostics() {
    return this.#diagnostics.length ? [...this.#diagnostics] : undefined;
  }

  processLogs(includeConsole = false) {
    const process = this.#logs;
    const console = includeConsole ? this.#archivedConsoleLines : [];
    const omitted =
      this.#consoleProcessOmitted + (includeConsole ? this.#archivedConsoleOmitted : 0);
    const total = process.length + console.length;
    if (!omitted && total <= 200) return [...process, ...console];
    const processCount = Math.min(process.length, 199 - Math.min(console.length, 100));
    const consoleCount = Math.min(console.length, 199 - processCount);
    return [
      `${omitted + total - processCount - consoleCount} lines omitted`,
      ...(processCount ? process.slice(-processCount) : []),
      ...(consoleCount ? console.slice(-consoleCount) : []),
    ];
  }

  consolePresentation() {
    const visible = [...this.#visibleConsoles.values()].filter(({ console }) => console.visible);
    const current = visible.pop();
    return {
      console: current && this.#consoleState(current.fn, current.console),
      suspendedTimers: visible.flatMap(({ fn, console }) =>
        console.schedule?.armed
          ? [{ title: fn.name, generation: console.schedule.generation }]
          : [],
      ),
      closedConsole: this.#closedConsole,
      closedConsoleError: this.#closedConsoleError,
    };
  }

  #consoleState(fn: ModelFunction, console: BorrowedConsole): TimerConsoleState {
    return {
      title: fn.name,
      mode: console.mode,
      timeZone: console.clock.timeZone,
      executed: console.executed,
      schedule: console.schedule && { ...console.schedule, serverNow: console.clock.now() },
      lines: console.lines.map(({ display }) => display),
      omitted: console.omitted,
      processOmitted: this.#consoleProcessOmitted || undefined,
    };
  }

  stopSuspendedConsole(generation: number) {
    const current = [...this.#visibleConsoles.values()].find(
      ({ console }) =>
        console.visible && console.schedule?.armed && console.schedule.generation === generation,
    );
    if (!current) throw new StorageError('タイマーは既に停止しています。', 409);
    this.#options.authorize('timer', current.fn.id);
    this.#stopConsole(current.console);
  }

  #stopConsole(console: BorrowedConsole) {
    if (!console.schedule?.armed) return;
    console.schedule = {
      ...console.schedule,
      armed: false,
      generation: ++this.#timerGeneration,
      target: undefined,
    };
    console.canStart = true;
    this.#consoleLine(console, 'タイマーを停止しました。');
  }

  #consoleLine(console: BorrowedConsole, text: string, replace = false) {
    if (!text) return;
    const previous = replace ? console.lines.pop() : undefined;
    const previousTime = previous?.display.match(/\(\d{2}-\d{2}:\d{2}:\d{2}\)$/)?.[0];
    const now = new Date(console.clock.now());
    const [day, hour, minute, second] = [
      now.getDate(),
      now.getHours(),
      now.getMinutes(),
      now.getSeconds(),
    ].map((value) => String(value).padStart(2, '0'));
    const bounded = boundedConsoleText(text);
    const time = `${day}-${hour}:${minute}:${second}`;
    const display = `> ${bounded.text} ${previousTime ? previousTime + ' - ' : ''}(${time})`.split(
      '\n',
    );
    console.lines.push(
      ...bounded.text.split('\n').map((text, index) => ({
        text,
        display: display[index]!,
      })),
    );
    const overflow = Math.max(0, console.lines.length - 200);
    console.omitted += overflow + bounded.omittedLines;
    if (overflow) console.lines.splice(0, overflow);
  }

  consoleOffers() {
    const offers = [...this.#consoles.values()].filter(({ wait }) => !wait || wait.epoch);
    if (offers.length) {
      this.#options.authorize('replay', this.functionId);
      for (const id of this.#contentFunctions)
        if (id !== this.functionId) this.#options.authorize('replay', id);
    }
    return offers.map(({ offer }) => offer);
  }

  expireConsoleReplay() {
    this.#consoleReplies.clear();
    this.#retries.clear();
  }

  /** Disposal is not a guest Exit and does not settle the Session. */
  async retireConsoles() {
    this.#retiringConsoles = true;
    for (const waiting of this.#consoles.values()) {
      if (waiting.wait) waiting.next.reject(retireBorrowedWait);
      else waiting.next.resolve(undefined);
    }
    this.#consoles.clear();
    try {
      this.retireCheckpoint();
    } finally {
      await Promise.all(this.#consoleTasks);
    }
  }

  replyConsole(offer: BorrowedConsoleOffer, input: BorrowedTimerAction) {
    const prior = this.#consoleReplies.get(offer);
    const waiting = this.#consoles.get(offer.id);
    if (!prior && waiting?.offer !== offer)
      throw new StorageError('Stale XF000 console step.', 409);
    this.#options.authorize(prior ? 'replay' : 'timer', offer.functionId);
    if (prior) {
      if (!isDeepStrictEqual(prior.action, input))
        throw new StorageError('Reused XF000 console step.', 409);
      return this.#deliver(prior.result, offer.functionId);
    }
    if (this.#failure) throw this.#failure;
    const lender = !offer.visible
      ? [...this.#consoles.values()].find(({ wait }) => wait?.epoch)?.wait
      : undefined;
    if (!offer.visible && !lender && !this.#rootFinished)
      throw new StorageError('XF000 console turn is busy.', 409);
    if (lender) this.#options.authorize('dispatch', lender.frame.functionId);
    const action = Object.freeze({ ...input });
    const step = waiting!.prepare(action);
    // Admission and authorization precede input and guest code. A competing
    // Session turn cannot consume this offer, even if the clock is already due.
    const failure = waiting!.admit(lender);
    const result = (this.#next = deferred<BorrowedDelivery>()).promise;
    this.#consoleReplies.set(offer, { action, result });
    // An older reply can contain the next offer. A WeakMap would still keep
    // the entire resulting chain alive through the initial, replayable reply.
    if (this.#consoleReplies.size > 64)
      this.#consoleReplies.delete(this.#consoleReplies.keys().next().value!);
    this.#consoles.delete(offer.id);
    if (failure) waiting!.next.reject(failure);
    else waiting!.next.resolve(step);
    return this.#deliver(result, offer.functionId);
  }

  retireRemovalApproval() {
    const pending = this.#removalApproval;
    if (!pending) return false;
    this.#removalApproval = undefined;
    try {
      this.#abandonExecution(pending.frame);
    } finally {
      pending.continuation.reject(retireBorrowedWait);
    }
    return true;
  }

  /** Private reply to the exact one-shot owner/row/epoch offer. No draft is
   * adopted at this boundary, even if a stale caller submits a fresh one. */
  replyRemovalApproval(reply: RetainedAggregateRemovalReply) {
    const pending = this.#removalApproval;
    if (
      !pending ||
      this.#failure ||
      reply.stepId !== pending.step.stepId ||
      reply.approvalId !== pending.step.approvalId ||
      reply.revision !== pending.step.revision ||
      !pending.current()
    )
      throw new StorageError('明細削除の確認は終了したか、版が変更されています。', 409);
    this.#options.authorize('approval', pending.frame.functionId);
    // Schema output is data-only. Do not invoke a choice getter while the
    // epoch is parked, including on an otherwise matching stale reply.
    const approve = Object.getOwnPropertyDescriptor(reply, 'approve')?.value as unknown;
    if (typeof approve !== 'boolean')
      throw new StorageError('明細削除の確認を選択してください。', 422);
    const resumed = this.#options.coordinator.resume(pending.frame.owner, pending.step);
    if (resumed.kind === 'refused')
      throw new StorageError('明細削除の確認を再開できません: ' + resumed.reason, 409);
    let fault: Error | undefined;
    if (resumed.kind === 'resumed' && pending.assertFresh) {
      try {
        pending.assertFresh();
      } catch (error) {
        if (error instanceof StorageError && error.status === 409 && !isTerminalHostError(error)) {
          // Reacquire before reading the pager but do not consume a stale
          // approval. Return the borrow without invoking the continuation.
          const parked = this.#options.coordinator.wait(pending.frame.owner, pending.step);
          if (parked.kind === 'waiting') {
            this.#removalApproval = {
              ...pending,
              step: { ...pending.step, epoch: parked.retained.epoch },
            };
            throw error;
          }
          fault = this.#outcomeError('removal wait', parked);
        } else fault = this.#terminal(error);
      }
    } else if (resumed.kind !== 'resumed') fault = this.#outcomeError('removal approval', resumed);
    const result = (this.#next = deferred<BorrowedDelivery>()).promise;
    this.#removalApproval = undefined;
    if (fault) pending.continuation.reject(fault);
    else pending.continuation.resolve(approve);
    return this.#deliver(result, pending.frame.functionId);
  }

  retryCheckpoint(retryId: string, conflict: WorkspaceMergeConflict) {
    // Unauthorized readers/retries must not consume the continuation or poison
    // the legitimate owner's VM. An opaque stored conflict alone grants nothing.
    const prior = this.#retries.get(retryId);
    const parked = this.#parked;
    if (prior) {
      if (prior.conflict !== conflict) throw new StorageError('Reused XF000 retry ID.', 409);
      this.#options.authorize('replay', prior.frame.functionId, conflict);
      return this.#deliver(prior.result, prior.frame.functionId, conflict);
    }
    if (!parked || parked.conflict !== conflict)
      throw new StorageError('Stale XF000 checkpoint retry.', 409);
    this.#options.authorize('retry', parked.frame.functionId, conflict);
    const outcome = this.#options.coordinator.retryCheckpoint(
      parked.frame.owner,
      retryId,
      conflict,
      (view) => {
        // Resolution authority isn't commit authority and the port may have
        // reacquired a different view. Don't enter a guest turn on denial.
        this.#options.authorize('commit', parked.frame.functionId);
        this.#assertFrameView(parked.frame, view);
        this.#assertCommitView(view);
        return true;
      },
    );
    if (outcome.kind === 'refused')
      throw new StorageError(
        'XF000 checkpoint retry refused: ' + outcome.reason,
        outcome.reason === 'unauthorized' ? 401 : 409,
      );
    const result = (this.#next = deferred<BorrowedDelivery>()).promise;
    this.#retries.set(retryId, { frame: parked.frame, conflict, result });
    if (outcome.kind === 'merge-conflict') this.#park({ ...parked, conflict: outcome });
    else {
      this.#parked = undefined;
      try {
        this.#clearTimerWrites(parked.frame);
        this.#committed(outcome);
        parked.continuation.resolve();
      } catch (error) {
        parked.continuation.reject(this.#terminal(error));
      }
    }
    return this.#deliver(result, parked.frame.functionId, conflict);
  }

  #emit(outcome: BorrowedTurnOutcome, conflictFunction?: string) {
    if (outcome.kind === 'failed') {
      // The failed use-right (including a lent console stack) has been
      // retired by the coordinator. End the waiters, not their guest rules.
      for (const waiting of this.#consoles.values()) {
        if (waiting.wait) waiting.next.reject(outcome.error);
        else waiting.next.resolve(undefined);
      }
      this.#consoles.clear();
    }
    const delivery = Object.freeze({
      ...outcome,
      diagnostics: Object.freeze([...this.#diagnostics]),
      logs: Object.freeze(this.processLogs()),
      receipts: Object.freeze([...this.#receipts]),
    });
    if (this.#rootFinished) this.#finished.resolve(delivery);
    this.#next.resolve({
      outcome: delivery,
      functions: [this.functionId, ...this.#contentFunctions],
      conflictFunction,
    });
  }

  #park(parked: ParkedXf000Checkpoint) {
    this.#parked = parked;
    this.#emit(
      {
        kind: 'merge-conflict',
        conflict: parked.conflict,
        message: 'Not committed; pending work retained. ' + parked.conflict.reason,
      },
      parked.frame.functionId,
    );
  }

  async #run() {
    try {
      const result = await this.#invoke(
        this.functionId,
        () => this.#parameters,
        undefined,
        undefined,
        this.#options.parent,
      );
      this.#rootFinished = true;
      if (
        (result.reportFaultPath === 'resumed-helper-without-return' ||
          result.reportFaultPath === 'resumed-execute') &&
        result.reportFault
      )
        this.#emit({ kind: 'failed', error: new Error(result.reportFault) });
      else {
        const type = this.#options.document.functions.find(
          ({ id }) => id === this.functionId,
        )?.type;
        if (result.normalErrorReturn && type !== 'XF290' && type !== 'XF390') {
          // An adopted helper Map can legitimately advertise its rendered PDF.
          // Do not advertise an unrelated fault PDF on an enclosing 99 return.
          this.#discardUnreceiptedReports(
            (id) =>
              this.#reportOutputs.get(id)?.settlement === 'return-only' &&
              result.returnMap.OUTPUT_ID !== id,
          );
        }
        this.#emit({ kind: 'returned', result });
      }
    } catch (error) {
      this.#rootFinished = true;
      this.#emit({ kind: 'failed', error: this.#cleanupFailure ?? this.#terminal(error) });
    }
  }

  whenFinished() {
    return this.#finished.promise;
  }

  retireCheckpoint() {
    const parked = this.#parked;
    if (!parked) return false;
    this.#parked = undefined;
    try {
      this.#retireCheckpointFrame(parked.frame);
    } catch (error) {
      // The host cancel can recognize this retirement failure and use the
      // terminal execution outcome. Other timer disposal errors still reject.
      throw this.#cleanupFailure ?? error;
    } finally {
      parked.continuation.reject(retireBorrowedWait);
    }
    return true;
  }

  #terminal(error: unknown) {
    return error === retireBorrowedWait
      ? retireBorrowedWait
      : (this.#failure ??= terminalHostError(error));
  }

  #outcomeError(action: string, outcome: TransactionFault | { kind: string; reason?: string }) {
    if ('fault' in outcome) {
      const { fault, cleanup, receipt } = outcome;
      if (receipt) this.#acceptReceipt(receipt);
      const error = this.#terminal(
        fault.kind === 'failed'
          ? fault.cause
          : new Error('Borrowed XF000 ' + action + ': ownership lost.'),
      );
      if (cleanup !== undefined) this.#recordCleanupFailure(error, cleanup);
      return error;
    }
    return this.#terminal(
      new Error('Borrowed XF000 ' + action + ' refused: ' + (outcome.reason ?? outcome.kind)),
    );
  }

  #recordCleanupFailure(error: Error, cleanup: unknown) {
    this.#cleanupFailure ??= terminalHostError(
      new AggregateError([error, cleanup], 'Borrowed XF000 fault cleanup failed.'),
    );
  }

  #committed(outcome: TransactionCheckpointOutcome) {
    if (outcome.kind !== 'committed') throw this.#outcomeError('checkpoint', outcome);
    this.#acceptReceipt(outcome.receipt);
  }

  #acceptReceipt(receipt: WorkspaceCommitReceipt) {
    this.#receipts.push(receipt);
    this.#options.receiptAccepted?.(receipt);
  }

  get disposalFailure() {
    return this.#cleanupFailure;
  }

  get incompleteRetirementFailure() {
    return this.#incompleteRetirementFailure;
  }

  #authorize(phase: 'dispatch' | 'commit', functionId: string) {
    if (this.#failure) throw this.#failure;
    try {
      this.#options.authorize(phase, functionId);
    } catch (error) {
      throw this.#terminal(error);
    }
  }

  #observeNativeClose(functionId: string, returnCode: string) {
    this.#options.nativeFunctionCloseObserver?.({ functionId, returnCode });
  }

  #independentFor(frame: BorrowedFrame | (() => BorrowedFrame)) {
    const current = typeof frame === 'function' ? frame : () => frame;
    return this.#options.independentOperators?.(
      () => current().owner,
      () => this.#authorize('dispatch', current().functionId),
      () => this.#authorize('commit', current().functionId),
    );
  }

  #assertWorkspaceView(view: DatabaseSync) {
    const { session } = this.#options.coordinator;
    const state = runtimeSession(view);
    if (
      state.id !== session.sessionId ||
      runtimeApplication(view).document !== this.#options.document ||
      state.revision !== session.definitionRevision
    )
      throw new Error('Borrowed XF000 workspace binding mismatch.');
  }

  #manual<T>(frame: BorrowedFrame, operation: (view: DatabaseSync) => T) {
    return this.#options.coordinator.manual(frame.owner, (view) => {
      this.#assertFrameView(frame, view);
      return operation(view);
    });
  }

  #assertFrameView(frame: BorrowedFrame, view: DatabaseSync) {
    this.#assertWorkspaceView(view);
    if (frame.checkView && (frame.checkView !== view || !view.isOpen || !view.isTransaction))
      throw terminalHostError(new Error('Retained CHECK lost its bound view.'));
    if (frame.statements && operatorStatementTurn(view) !== frame.statements.turn)
      throw new OwnerTurnInvariantError('turn', 'Owner close: changed XF000 statement policy.');
  }

  #sessionLookupFailure(action: string, args: unknown[]) {
    if (
      action !== 'sessionCall' ||
      this.#options.document.functions.some(({ id }) => id === args[0])
    )
      return;
    this.#authorize('dispatch', String(args[0]));
    readCallWireParameters(args[1]);
    return { dispatchFailure: '呼び出す機能がありません。' };
  }

  async #invoke(
    functionId: string,
    parameters: () => ScriptParameters,
    parent?: BorrowedFrame,
    transfer?: MapTransfer,
    detachedParent?: TransactionOwner,
    inputExchange?: true,
  ): Promise<BorrowedReturn> {
    this.#authorize('dispatch', functionId);
    const observed = { frameId: randomUUID(), functionId, depth: parent ? parent.depth + 1 : 0 };
    const invoke = () =>
      this.#invokeNative(observed, parameters, parent, transfer, detachedParent, inputExchange);
    return this.#options.activity?.()?.invoke(observed, invoke, parent?.id) ?? invoke();
  }

  async #invokeNative(
    observed: ExecutionFrame,
    parameters: () => ScriptParameters,
    parent?: BorrowedFrame,
    transfer?: MapTransfer,
    detachedParent?: TransactionOwner,
    inputExchange?: true,
  ): Promise<BorrowedReturn> {
    const { coordinator, document } = this.#options;
    if (coordinator.session.definitionId !== document.id)
      throw this.#terminal(new Error('Borrowed XF000 definition mismatch.'));
    const { functionId, depth, frameId: id } = observed;
    if (depth >= 16) throw this.#terminal(webLimitRefusal('機能呼出の深さが上限を超えました。'));
    const fn = document.functions.find((item) => item.id === functionId);
    if (!fn) throw new NativeFunctionDispatchError('機能がありません: ' + functionId);
    if (this.#options.externalScript) assertExternalScriptFunction(fn);
    this.#contentFunctions.add(fn.id);
    const report = this.#options.reports && (fn.type === 'XF290' || fn.type === 'XF390');
    const adapter = fn.type === 'XF000' ? undefined : this.#options.childAdapters?.[fn.type];
    const selection = (fn.type === 'XF100' || fn.type === 'XF110') && this.#options.selection;
    const header = fn.type === 'XF300' && this.#options.header;
    const record = fn.type === 'XF200' && this.#options.record;
    const aggregate = fn.type === 'XF310' && this.#options.aggregate;
    if (
      parent?.checkView &&
      fn.type !== 'XF000' &&
      !report &&
      !selection &&
      !header &&
      !record &&
      !aggregate
    )
      throw new OwnerTurnInvariantError(
        'registration',
        'Retained CHECK requires a registered child driver.',
      );
    if (
      ((selection || header || record || aggregate || report) && adapter) ||
      (fn.type !== 'XF000' &&
        !selection &&
        !header &&
        !record &&
        !aggregate &&
        !report &&
        (!parent || !adapter))
    )
      throw new OwnerTurnInvariantError(
        'registration',
        `Owner close: ${fn.type} mixed or unregistered frame.`,
      );
    const timer =
      fn.type === 'XF000' ? parseTimerOption(fn.attributes.TimerOption ?? '') : undefined;
    const timerWrites: BorrowedTimerWrites | undefined = parent?.timerWrites
      ? { dirty: false, parent: parent.timerWrites, state: parent.timerWrites.state }
      : timer && timer.kind !== 'none'
        ? {
            dirty: false,
            state: {
              markers: new Set<BorrowedTimerWrites>(),
              snapshots: new Set<BorrowedTimerSnapshot>(),
            },
          }
        : undefined;
    if (timerWrites) timerWrites.state.markers.add(timerWrites);
    // A modal timer child may borrow a pinned parent's current view just like
    // an ordinary XF000 child. The inherited checkView still fences all of its
    // work until the modal returns; a later detached tick has a new owner.
    if (timer && timer.kind !== 'none' && !this.#options.consoleClock)
      throw terminalHostError(new Error('XF000 timer clock is not registered.'));
    const issues = functionStartIssues(fn, document);
    if (issues.length)
      throw this.#terminal(
        new Error(issues.map(({ target, message }) => `${target}: ${message}`).join('\n')),
      );
    // Authority observers need the stack, not a SQL borrow. A refusal here
    // cannot fault-discard the Session's pending image.
    this.#options.frameObserver?.enter(observed);
    let frame: BorrowedFrame | undefined;
    let consoleOwnsTimerWrites = false;
    try {
      // A separately retained execution can be cancelled independently of the
      // host that lent it a borrow. Inline guest calls share the execution scope.
      const attached = !parent && detachedParent !== undefined;
      const admission = coordinator.borrow(
        id,
        parent?.owner ?? detachedParent,
        attached || undefined,
      );
      if (admission.kind !== 'owned') throw this.#outcomeError('borrow', admission);
      frame = Object.freeze({
        id,
        owner: admission.owner,
        functionId,
        depth,
        timerWrites,
        checkView: parent?.checkView,
        inputExchange,
      });
      if (!parent && !detachedParent && this.#options.bindRoot)
        coordinator.manual(frame.owner, this.#options.bindRoot);
      const turn = this.#manual(frame, (view) => {
        if (
          TableEvaluators.inOperation(view) ||
          (isTransactionCheckpointProhibited(view) &&
            !(parent && this.#aggregatePreviewOwners.has(parent.owner)))
        )
          throw terminalHostError(
            new Error('Borrowed execution entered a legacy transaction scope.'),
          );
        authorizeConnection(view);
        return fn.type === 'XF000' ? operatorStatementTurn(view) : undefined;
      });
      if (fn.type === 'XF000') frame = Object.freeze({ ...frame, statements: { turn } });
      if (attached) this.#openCancellationScope(frame, 'attached_execution');
      else if (!parent) {
        this.#openCancellationScope(frame, 'root_execution');
        frame = Object.freeze({ ...frame, rootCancellationScope: true });
      }
      const input = parameters();
      if (timer && timer.kind !== 'none') {
        const consoleResult = this.#openConsole(frame, fn, timer.kind, input, transfer);
        consoleOwnsTimerWrites = true;
        const { result, backgroundScheduled } = await consoleResult;
        if (!backgroundScheduled && frame.timerWrites?.dirty && frame.timerWrites.parent)
          frame.timerWrites.parent.dirty = true;
        return result;
      }
      const result = await (selection
        ? this.#selection(frame, fn, input, transfer, selection)
        : header
          ? this.#header(frame, fn, input, transfer, header)
          : record
            ? this.#record(
                frame,
                fn,
                input,
                transfer,
                record,
                !!parent && this.#aggregatePreviewOwners.has(parent.owner),
              )
            : aggregate
              ? this.#aggregate(frame, fn, input, transfer, aggregate)
              : report
                ? this.#report(frame, fn, input, transfer)
                : adapter
                  ? this.#invokeRetainedAdapter(adapter, fn, frame, input, transfer)
                  : this.#frame(frame, fn, input, transfer));
      const { RETURN_CODE: returnCode } = validateReturnMap(result.returnMap, fn.id);
      // XF110/XF200 can deliver a Map without taking the native error close.
      if (fn.type !== 'XF110' && !record && !aggregate && typeof returnCode === 'string')
        this.#observeNativeClose(fn.id, returnCode);
      this.#returnBorrow(frame);
      if (frame.timerWrites?.dirty && frame.timerWrites.parent)
        frame.timerWrites.parent.dirty = true;
      return result;
    } catch (cause) {
      const error = this.#terminal(cause);
      // Retirement is not a native catch, a failed use-right, or a rewind.
      if (frame && cause === retireBorrowedWait) {
        this.#abandonExecution(frame);
      } else if (frame) this.#failFrame(frame, error);
      throw error;
    } finally {
      if (parent && frame?.timerWrites && !consoleOwnsTimerWrites)
        frame.timerWrites.state.markers.delete(frame.timerWrites);
      this.#options.frameObserver?.leave(observed);
    }
  }

  #resumeCooperativeWork(frame: BorrowedFrame, revalidate: () => void) {
    if (this.#options.acknowledgeCancellation?.()) {
      // Drain the entire cancelled execution before a callee or suspended
      // caller runs a lexical finally. The coordinator owns physical order.
      this.#abandonExecution(frame);
      throw retireBorrowedWait;
    }
    revalidate();
  }

  #abandonExecution(frame: BorrowedFrame) {
    this.#assertAbandoned(this.#options.coordinator.abandonExecution(frame.owner));
  }

  abandonPresentation(stepId: string) {
    this.#assertAbandoned(this.#options.coordinator.abandonPresentation(stepId));
  }

  #assertAbandoned(
    result: ReturnType<ApplicationTransactionCoordinator<DatabaseSync>['abandonExecution']>,
  ) {
    if (result.kind === 'returned' || (result.kind === 'refused' && result.reason === 'stale'))
      return;
    throw this.#retirementFailure(result);
  }

  #failFrame(frame: BorrowedFrame, error: Error) {
    const { coordinator } = this.#options;
    if (coordinator.activeEpoch(frame.owner)) {
      const failed = coordinator.failOwner(frame.owner, { kind: 'failed', cause: error });
      if (failed.kind === 'terminal' && failed.cleanup !== undefined)
        this.#recordCleanupFailure(error, failed.cleanup);
    }
  }

  async #dialogWait(
    frame: BorrowedFrame,
    dialog: ScriptDialog & { kind: 'input' | 'option' | 'checklist' | 'workspaceFile' },
    validate: (reply: ExecutionReply) => ExecutionReply,
  ) {
    if (this.#options.externalScript) throw this.#terminal(externalScriptInteraction());
    const present = this.#options.dialog;
    if (!present)
      throw this.#terminal(
        new OwnerTurnInvariantError(
          'registration',
          'Borrowed script dialog presenter is not registered.',
        ),
      );
    const { coordinator } = this.#options;
    const stepId = randomUUID();
    const waiting = coordinator.wait(frame.owner, { stepId });
    if (waiting.kind !== 'waiting') throw this.#outcomeError('dialog wait', waiting);
    const resume = () => coordinator.resume(frame.owner, { stepId, epoch: waiting.retained.epoch });
    let admitted = false;
    try {
      const reply = await present({
        stepId,
        dialog: structuredClone(this.#withReportDiagnostic(dialog)),
        chooserNavigation: (key, folder, filter) => {
          if (admitted || dialog.kind !== 'input') return;
          const config = dialog.fields.find((field) => field.key === key)?.chooser;
          if (!config) return;
          config.currentFolder = folder;
          config.filter = filter;
        },
        admit: (input) => {
          if (input.stepId !== stepId || admitted)
            throw new StorageError('この入力要求は終了しています。', 409);
          this.#options.authorize('dispatch', frame.functionId);
          const reply = validate(input);
          const resumed = resume();
          if (resumed.kind === 'refused')
            throw new StorageError('この入力要求は終了しています。', 409);
          if (resumed.kind !== 'resumed') throw this.#outcomeError('dialog resume', resumed);
          admitted = true;
          this.#dialogAdmissions++;
          return reply;
        },
      });
      if (!admitted) throw new Error('Borrowed dialog resolved without admission.');
      return reply;
    } catch (cause) {
      if (cause === retireBorrowedWait) {
        // Private presenters can reject without the workspace presentation hook.
        this.#abandonExecution(frame);
        throw cause;
      }
      const error = this.#terminal(cause);
      if (!admitted) {
        const resumed = resume();
        if (resumed.kind === 'resumed') this.#failFrame(frame, error);
        else if (resumed.kind === 'terminal') this.#outcomeError('dialog wait failure', resumed);
      }
      throw error;
    }
  }

  get #checkList() {
    const owner = this.#options.coordinator;
    let list = workspaceCheckLists.get(owner);
    if (!list) workspaceCheckLists.set(owner, (list = new CheckList()));
    return list;
  }
  #dialogAdmissions = 0;
  readonly #reportDialogDiagnostics = new Set<string>();

  #withReportDiagnostic<T extends ScriptDialog>(dialog: T): T {
    if (!this.#reportDialogDiagnostics.size) return dialog;
    const messages = [...this.#reportDialogDiagnostics].filter(
      (text) => !dialog.message.includes(text),
    );
    this.#reportDialogDiagnostics.clear();
    return {
      ...dialog,
      message: [dialog.message, ...messages].filter(Boolean).join('\n'),
      messageSeverity: 'error',
    };
  }
  readonly #aggregatePreviewOwners = new Set<TransactionOwner>();
  #evaluatorChildDepth = 0;
  #evaluatorReportPreviewDepth = 0;
  #sublistValidationDepth = 0;
  readonly #parkedHeaderReads = new WeakSet<TransactionOwner>();

  async #auxiliaryDialog(
    frame: BorrowedFrame,
    action: 'checklist' | 'workspaceFile',
    args: unknown[],
  ) {
    if (action === 'workspaceFile') {
      const { dialog, path } = this.#manual(frame, (view) => ({
        dialog: workspaceChooser(view, args),
        path: workspaceSidecarPath(view),
      }));
      if (!path) throw this.#terminal(new Error('Workspace file chooser has no project sidecar.'));
      const reply = await this.#dialogWait(frame, dialog, (input) => {
        if (
          Object.keys(input).some((key) => !['stepId', 'cancel', 'values'].includes(key)) ||
          Object.keys(input.values).some((key) => key !== 'path')
        )
          throw new StorageError('作業領域の選択を確認してください。', 422);
        return input.cancel
          ? input
          : {
              ...input,
              values: { path: acceptWorkspaceChoice(path, dialog, input.values.path) },
            };
      });
      return reply.cancel ? '' : reply.values.path;
    }
    const [method, ...rest] = args;
    if (method !== 'request') return this.#checkList.operation(String(method), rest);
    const dialog = this.#checkList.request(rest[0]);
    try {
      const offered = new Set(dialog.rows.map(({ key }) => key));
      const reply = await this.#dialogWait(frame, dialog, (input) => {
        if (
          Object.keys(input).some(
            (key) => !['stepId', 'cancel', 'values', 'checked'].includes(key),
          ) ||
          Object.keys(input.values).length ||
          (!input.cancel && !input.checked) ||
          (input.checked &&
            (new Set(input.checked).size !== input.checked.length ||
              input.checked.some((key) => !offered.has(key))))
        )
          throw new StorageError('表示されたチェック項目を選び直してください。', 422);
        return input;
      });
      return this.#checkList.accept(dialog, reply.checked ?? [], reply.cancel);
    } finally {
      this.#checkList.clear();
    }
  }

  async #scriptDialog(frame: BorrowedFrame, payload: unknown, evaluator?: { checking: boolean }) {
    const parsed = scriptDialogSchema.safeParse(payload);
    if (!parsed.success)
      throw terminalHostError(new Error('未対応または不正なダイアログ定義です。'));
    const dialog: ScriptDialog & { kind: 'input' | 'option' } = parsed.data;
    const { document } = this.#options;
    for (const field of dialog.fields) {
      if (!field.prompt) continue;
      try {
        recordPromptFunction(document, inputPromptCall(field, dialog.fields));
      } catch (error) {
        field.promptDiagnostic = error instanceof Error ? error.message : String(error);
      }
    }
    const callerMessage = dialog.message;
    const callerSeverity = dialog.messageSeverity;
    const values = () => Object.fromEntries(dialog.fields.map(({ key, value }) => [key, value]));
    const indexes = () =>
      Object.fromEntries(
        dialog.fields
          .filter(({ type }) => type === 'LISTBOX')
          .map((field) => [
            field.key,
            field.itemIndex ??
              field.items.findIndex((item) => isDeepStrictEqual(item.value, field.value)),
          ]),
      );
    const choosers = () =>
      Object.fromEntries(
        dialog.fields.flatMap((field) =>
          field.chooser
            ? [
                [
                  field.key,
                  { currentFolder: field.chooser.currentFolder, filter: field.chooser.filter },
                ],
              ]
            : [],
        ),
      );
    for (;;) {
      const reply = await this.#dialogWait(frame, dialog, (input) =>
        validateBorrowedScriptReply(dialog, input),
      );
      if (dialog.kind === 'option') return { cancel: reply.cancel, choice: reply.choice };
      for (const field of dialog.fields) {
        const previous = field.value;
        field.value = reply.values[field.key];
        if (field.type === 'LISTBOX')
          field.itemIndex =
            reply.inputItems?.[field.key] ??
            (isDeepStrictEqual(previous, field.value) && field.itemIndex !== undefined
              ? field.itemIndex
              : field.items.findIndex((item) => isDeepStrictEqual(item.value, field.value)));
      }
      if (reply.cancel || reply.action !== 'inputPrompt')
        return {
          cancel: reply.cancel,
          values: values(),
          inputItems: indexes(),
          choosers: choosers(),
        };
      const field = dialog.fields.find(({ key }) => key === reply.source)!;
      const call = inputPromptCall(field, dialog.fields);
      const settleExchange = this.#openCancellationScope(frame, 'input_exchange');
      try {
        if (evaluator) this.#evaluatorChildDepth++;
        if (evaluator?.checking) this.#evaluatorReportPreviewDepth++;
        let child: BorrowedReturn;
        try {
          child = await this.#invoke(
            call.functionId,
            () => inputPromptParameters(call, dialog.fields),
            frame,
            undefined,
            undefined,
            true,
          );
        } finally {
          if (evaluator?.checking) this.#evaluatorReportPreviewDepth--;
          if (evaluator) this.#evaluatorChildDepth--;
        }
        this.#authorize('dispatch', frame.functionId);
        this.#assertPromptReturned(child);
        dialog.fields = applyInputPrompt(call, dialog.fields, child.returnMap);
        dialog.message = callerMessage;
        dialog.messageSeverity = callerSeverity;
        settleExchange(child.returnMap.RETURN_CODE === '99');
        if (child.returnMap.RETURN_TO === 'MENU')
          return { cancel: true, values: values(), inputItems: indexes(), choosers: choosers() };
      } catch (error) {
        if (this.#failure || isTerminalHostError(error)) throw this.#failure ?? error;
        settleExchange(true);
        dialog.message = [
          callerMessage,
          '候補の呼出を終了しました: ' + (error instanceof Error ? error.message : String(error)),
        ]
          .filter(Boolean)
          .join('\n');
        dialog.messageSeverity = 'error';
      }
    }
  }

  #openCancellationScope(frame: BorrowedFrame, purpose: string) {
    const { coordinator } = this.#options;
    const timerSnapshot = this.#captureTimerWrites(frame);
    const preserveDisplayedRoot = () =>
      purpose === 'root_execution' && this.#parkedHeaderReads.has(frame.owner);
    let opened: ReturnType<typeof coordinator.openScope>;
    try {
      opened = coordinator.openScope(frame.owner, (view) => {
        const name = purpose + '_' + randomUUID().replaceAll('-', '');
        const workspaceScope = (view: DatabaseSync) =>
          (
            view as DatabaseSync & {
              scope?: (
                operation: 'savepoint' | 'release' | 'rollback-to',
                name: string,
                external?: boolean,
              ) => void;
            }
          ).scope;
        return {
          activate: (view) => {
            const scope = workspaceScope(view as DatabaseSync);
            if (scope)
              scope.call(
                view,
                'savepoint',
                name,
                purpose === 'root_execution' || purpose === 'attached_execution',
              );
            else view.exec('SAVEPOINT ' + name);
          },
          finish: (view) => {
            const scope = workspaceScope(view as DatabaseSync);
            if (scope) scope.call(view, 'release', name);
            else view.exec('RELEASE ' + name);
            this.#settleTimerWriteSnapshot(timerSnapshot, false);
          },
          abort: (view) => {
            const scope = workspaceScope(view as DatabaseSync);
            if (scope) {
              scope.call(view, 'rollback-to', name);
              scope.call(view, 'release', name);
            } else view.exec('ROLLBACK TO ' + name + '; RELEASE ' + name);
            this.#settleTimerWriteSnapshot(timerSnapshot, true);
          },
          get abortOnRetire() {
            // Retiring a displayed root header is not a second XF300 rewind.
            return preserveDisplayedRoot() ? undefined : true;
          },
        };
      });
    } catch (error) {
      this.#settleTimerWriteSnapshot(timerSnapshot, false);
      throw error;
    }
    if (opened.kind !== 'opened') {
      this.#settleTimerWriteSnapshot(timerSnapshot, false);
      throw this.#outcomeError(purpose, opened);
    }
    return (discard: boolean) => {
      const state = coordinator.scopeState(frame.owner, opened.scope);
      // A parked child or retired epoch is unwound by the host, not this finally.
      if (state !== 'active') return;
      const outcome = discard
        ? coordinator.abortScope(frame.owner, opened.scope)
        : coordinator.finishScope(frame.owner, opened.scope);
      if (outcome.kind !== 'closed') throw this.#outcomeError(purpose, outcome);
    };
  }

  #returnBorrow(frame: BorrowedFrame) {
    const returned = this.#options.coordinator.retire(frame.owner);
    if (returned.kind !== 'returned') throw this.#retirementFailure(returned);
  }

  #retireCheckpointFrame(frame: BorrowedFrame) {
    // RV-21: release all scopes being retired, without aborting pending SQL.
    // Fence the VM even if disposal fails; QuickJS does not preserve error identity.
    this.#retiredCheckpoint = frame.owner;
    this.#returnBorrow(frame);
  }

  #retirementFailure(result: TransactionFault | { kind: string; reason?: string }) {
    const error = this.#outcomeError('return', result);
    this.#cleanupFailure ??= error;
    if (!('retirementScopesCompleted' in result && result.retirementScopesCompleted))
      this.#incompleteRetirementFailure ??= error;
    return error;
  }

  #rewind(frame: BorrowedFrame, returnedOutputs: readonly unknown[] = []) {
    if (frame.checkView) this.#manual(frame, (view) => this.#assertCommitView(view));
    const outcome = this.#options.coordinator.rewind(frame.owner);
    if (outcome.kind !== 'rewound') throw this.#outcomeError('rewind', outcome);
    this.#discardUnreceiptedReports((id) => !returnedOutputs.includes(id));
    this.#clearTimerWrites(frame);
    if (frame.checkView) this.#manual(frame, authorizeConnection);
  }

  #captureTimerWrites(frame: BorrowedFrame): BorrowedTimerSnapshot {
    const state = frame.timerWrites?.state;
    const markers = new Map([...(state?.markers ?? [])].map((marker) => [marker, marker.dirty]));
    const snapshot = { active: true, state, markers };
    state?.snapshots.add(snapshot);
    return snapshot;
  }

  #settleTimerWriteSnapshot(snapshot: BorrowedTimerSnapshot, restore: boolean) {
    if (!snapshot.active) return;
    if (restore && snapshot.state)
      for (const marker of snapshot.state.markers)
        marker.dirty = snapshot.markers.get(marker) ?? false;
    snapshot.active = false;
    snapshot.state?.snapshots.delete(snapshot);
  }

  #clearTimerWrites(frame: BorrowedFrame) {
    const state = frame.timerWrites?.state;
    if (!state) return;
    for (const marker of state.markers) marker.dirty = false;
    for (const snapshot of state.snapshots) if (snapshot.active) snapshot.markers.clear();
  }

  #assertCommitView(view: DatabaseSync) {
    assertTransactionCheckpointAllowed(view);
    authorizeConnection(view);
  }

  async #commit(
    frame: BorrowedFrame,
    authority: TransactionCheckpointAuthority = { kind: 'explicit', permitted: true },
  ) {
    this.#authorize('commit', frame.functionId);
    this.#manual(frame, (view) => this.#assertCommitView(view));
    const coordinator = this.#options.coordinator;
    const durable = new Set(this.#receipts.flatMap(({ outputIds }) => outputIds));
    // Authored Map99 can render before an SQL checkpoint. Register its bytes
    // with the next receipt (R28-06). A caught helper fault may return a PDF
    // to its own script caller, but an unrelated commit must not publish it (RV08).
    for (const [id, artifact] of this.#reportOutputs) {
      if (durable.has(id) || artifact.settlement !== 'checkpoint') continue;
      const staged = coordinator.stage(frame.owner, {
        outputId: id,
        discard: () => this.#reportOutputs.delete(id),
      });
      if (staged.kind !== 'staged') throw this.#outcomeError('pending report output stage', staged);
    }
    const outcome = coordinator.checkpoint(
      frame.owner,
      randomUUID(),
      authority,
      this.#options.externalScript,
    );
    if (outcome.kind !== 'merge-conflict') {
      if (outcome.kind === 'committed') this.#clearTimerWrites(frame);
      this.#committed(outcome);
      return;
    }
    if (this.#retiringConsoles) {
      this.#retireCheckpointFrame(frame);
      throw retireBorrowedWait;
    }
    if (this.#listChild) {
      // No retry transport in this lane. Return the parked stack without
      // settling its pending effects or delivering success to either rule.
      for (;;) {
        const returned = this.#options.coordinator.retire(frame.owner);
        if (returned.kind === 'refused' && returned.reason === 'busy') {
          await new Promise<void>((resolve) => setTimeout(resolve, 20));
          continue;
        }
        if (
          returned.kind !== 'returned' &&
          !(returned.kind === 'refused' && returned.reason === 'stale')
        )
          throw this.#outcomeError('list child conflict return', returned);
        throw this.#terminal(new StorageError('子処理の確定が競合しました。', 409));
      }
    }
    const continuation = deferred<void>();
    this.#park({ frame, conflict: outcome, continuation });
    // This promise is the original Asyncify control. Do not return, reject or
    // enter an owner helper at conflict; even an ancestor remains suspended.
    await continuation.promise;
  }

  #bindRuleTableCopy(rules: RuleExecution, frame: BorrowedFrame, preflight: () => unknown) {
    if (!this.#options.workspace) return;
    rules.enableSessionTableCopy(async (args) => {
      this.#authorize('commit', frame.functionId);
      const view = <T>(work: (db: DatabaseSync) => T) =>
        this.#manual(frame, (db) => {
          this.#assertCommitView(db);
          return work(db);
        });
      view(() => {});
      preflight();
      return copySessionTable(
        {
          view,
          commit: () => {
            preflight();
            return this.#commit(frame);
          },
          rollback: () => this.#rewind(frame),
          wrote: (count) => {
            if (count > 0 && frame.timerWrites) frame.timerWrites.dirty = true;
          },
        },
        this.#options.document,
        frame.functionId,
        args,
      );
    });
  }

  async #aggregate(
    frame: BorrowedFrame,
    fn: ModelFunction,
    input: ScriptParameters,
    transfer: MapTransfer | undefined,
    present: NonNullable<BorrowedXf000Options['aggregate']>,
  ) {
    const { coordinator, document } = this.#options;
    const db = this.#manual(frame, (view) => view);
    const table = document.tables.find(({ id }) => id === fn.table)!;
    const fields = headerKeyFields(fn, table);
    let key: RecordValues = {};
    for (const field of fields) {
      const value = input[`${fn.table}.${field.id}`] ?? input[field.id];
      if (value == null) continue;
      if (!isLongTransfer(value) && !['string', 'number'].includes(typeof value))
        throw new StorageError('見出しキーを指定してください。', 422);
      const text = isLongTransfer(value) ? value.$xteaLong : String(value);
      if (!missingReferenceValue(field, text)) key[field.id] = text;
    }
    const required = fields.some(({ id }) => !Object.hasOwn(key, id));
    let closing = false;
    const receiver = new OwnerClose(
      'XF310',
      (signal) => {
        closing = true;
        this.#observeNativeClose(fn.id, '99');
        if (signal.origin === 'native-catch') {
          const message = boundedConsoleText(signal.error.message).text;
          if (message && !this.#logs.includes(message)) {
            this.#logs.push(message);
            if (this.#logs.length > 200) this.#logs.shift();
          }
        }
      },
      { coordinator, owner: frame.owner },
    );
    const retained = this.#registerRetainedCheck(frame, fn, input, transfer, receiver);
    const { rules } = retained;
    const openPreviewScope = () => this.#openCancellationScope(frame, 'aggregate_preview');
    let settleEdit: ReturnType<typeof openPreviewScope> | undefined;
    const endEdit = (discard: boolean) => {
      settleEdit?.(discard);
      settleEdit = undefined;
    };
    let caughtScriptError: string | undefined;
    const readResult = () => {
      const maps = rules.snapshotMaps(true);
      validateReturnMap(maps.returnMap, fn.id);
      return { ...maps, caughtScriptError, normalErrorReturn: maps.returnMap.RETURN_CODE === '99' };
    };
    try {
      this.#bindRuleTableCopy(rules, frame, readResult);
      await rules.enableAsync(
        async ({ action, args }) => {
          this.#authorize('dispatch', fn.id);
          this.#manual(frame, authorizeConnection);
          switch (action) {
            case 'call':
            case 'sessionCall':
              return (
                this.#sessionLookupFailure(action, args) ??
                (await this.#invoke(
                  String(args[0]),
                  () => readCallWireParameters(args[1]),
                  frame,
                  args[2] as MapTransfer,
                ))
              );
            case 'commit':
              readResult();
              await this.#commit(frame);
              return null;
            case 'rollback':
              this.#rewind(frame);
              return null;
            case 'dialog':
              return await this.#scriptDialog(
                frame,
                args[0],
                rules.hasActiveEvaluatorWrite ? { checking: false } : undefined,
              );
            case 'checklist':
            case 'workspaceFile':
              return await this.#auxiliaryDialog(frame, action, args);
            case 'cancel': {
              // XF310.java:1086–1091: dismissing the notification precedes
              // the closing flag and the guest's update to its live Map.
              const message = args[0] ? boundedConsoleText(String(args[0])).text : '';
              if (message) {
                await this.#scriptDialog(frame, {
                  kind: 'option',
                  title: 'お知らせ',
                  message,
                  options: ['OK'],
                  fields: [],
                });
                this.#logs.push(message);
              }
              closing = true;
              return null;
            }
            case 'log':
            case 'status':
              this.#logs.push(boundedConsoleText(String(args[0] ?? '')).text);
              return null;
          }
          throw this.#terminal(invalidBorrowedControl('XF310', action));
        },
        undefined,
        undefined,
        () => {
          closing = true;
        },
      );
      // XF310 initializes its own return Map to 21 before entering the key/read loop.
      // Explicit rule edits, a missing key and native closing still override it.
      rules.mergeReturnMap({ RETURN_CODE: '21' });
      const load = (prior?: RecordValues) =>
        loadBorrowedAggregateAsync(
          db,
          rules,
          fn.id,
          key,
          {
            isClosing: () => closing,
            onFault: (error) => {
              this.#rewind(frame);
              caughtScriptError = boundedConsoleText(error.message).text;
              this.#diagnostics.push(caughtScriptError);
              rules.signalOwnerClose(receiver, { origin: 'native-catch', error });
            },
          },
          prior,
        );
      let loaded;
      let keyMessage = '編集する見出しのキーを指定してください。';
      let entered: RecordValues = {};
      let ownsKeyMap = false;
      for (;;) {
        if (required) {
          const receive = this.#options.header;
          if (!receive)
            throw this.#terminal(new Error('XF310 header key presenter is not registered.'));
          const stepId = randomUUID();
          const waiting = coordinator.wait(frame.owner, { stepId });
          if (waiting.kind !== 'waiting') throw this.#outcomeError('aggregate key wait', waiting);
          const offered = headerKeyDialogFields(fields, entered);
          let admitted = false;
          const admit = (reply: ExecutionReply) => {
            this.#options.authorize('dispatch', fn.id);
            if (
              reply.stepId !== stepId ||
              Object.keys(reply.values).some((id) => !offered.some((field) => id === field.key))
            )
              throw new StorageError('提示されていないキー項目です。', 422);
            const values = reply.cancel
              ? {}
              : Object.fromEntries(
                  offered.map((field, index) => {
                    const value = Object.hasOwn(reply.values, field.key)
                      ? reply.values[field.key]
                      : field.value;
                    // A blank required control is not an explicit numeric zero.
                    if (value === '' && missingReferenceValue(fields[index]!, value))
                      throw new StorageError('見出しのキーを入力してください。', 422);
                    return [
                      field.key,
                      String(validateHeaderKeyDialogValue(field, value, fields[index])),
                    ];
                  }),
                );
            if (
              !reply.cancel &&
              fields.some((field) => missingReferenceValue(field, values[field.id]))
            )
              throw new StorageError('見出しのキーを入力してください。', 422);
            const resumed = coordinator.resume(frame.owner, {
              stepId,
              epoch: waiting.retained.epoch,
            });
            if (resumed.kind === 'refused')
              throw new StorageError('この入力要求は終了しています。', 409);
            if (resumed.kind !== 'resumed')
              throw this.#outcomeError('aggregate key resume', resumed);
            admitted = true;
            return { ...reply, values };
          };
          let reply: ExecutionReply;
          try {
            const received = await receive({
              stepId,
              admit,
              dialog: {
                kind: 'input',
                title: fn.name + '・見出しキー',
                message: keyMessage,
                options: [],
                fields: offered,
              },
            });
            reply = admitted ? received : admit(received);
          } catch (cause) {
            if (cause === retireBorrowedWait) throw cause;
            const fault = this.#terminal(cause);
            if (!admitted) {
              const resumed = coordinator.resume(frame.owner, {
                stepId,
                epoch: waiting.retained.epoch,
              });
              if (resumed.kind === 'resumed') this.#failFrame(frame, fault);
              else if (resumed.kind === 'terminal')
                this.#outcomeError('aggregate key wait failure', resumed);
            }
            throw fault;
          }
          key = reply.cancel
            ? {}
            : Object.fromEntries(
                Object.entries(reply.values).map(([id, value]) => [id, String(value)]),
              );
          // The dialog owns a separate parameter Map; never mutate the caller's input.
          if (ownsKeyMap) {
            rules.clearOwnedParameters();
            rules.putEnteredKeys(key);
          } else {
            rules.rebindParameters(key);
            ownsKeyMap = true;
          }
          if (reply.cancel) {
            rules.mergeReturnMap({ RETURN_CODE: '01' });
            return readResult();
          }
          entered = key;
          rules.mergeReturnMap(key);
        }
        settleEdit ??= this.#openCancellationScope(frame, 'aggregate_edit');
        loaded = await load();
        if (!required || closing || loaded.kind !== 'not-found') break;
        endEdit(true);
        keyMessage = HEADER_KEY_NOT_FOUND;
      }
      if (loaded.kind === 'not-found' && !closing) rules.mergeReturnMap({ RETURN_CODE: '01' });
      if (loaded.kind !== 'loaded' || closing) {
        endEdit(closing);
        return readResult();
      }
      const { snapshot } = loaded;
      let aggregate = new AggregateFrame(db, fn.id, key, { rules, snapshot, openPreviewScope });
      let refreshedImage = false;
      const act = retained.retainAggregate(
        aggregate,
        () => closing,
        async (prior) => {
          const detail = document.tables.find(({ id }) => id === fn.details[0]?.table)!;
          const release = refreshedImage
            ? undefined
            : rules.retainReadScopes(
                prior.snapshot.rows.map(({ values }) => ({ table: detail, scope: values })),
              );
          try {
            settleEdit ??= this.#openCancellationScope(frame, 'aggregate_edit');
            const loaded = await load(refreshedImage ? undefined : prior.snapshot.header.values);
            if (loaded.kind === 'not-found' && !closing)
              rules.mergeReturnMap({ RETURN_CODE: '01' });
            if (loaded.kind !== 'loaded' || closing) {
              endEdit(closing);
              return readResult();
            }
            return (aggregate = new AggregateFrame(db, fn.id, key, {
              rules,
              snapshot: loaded.snapshot,
              openPreviewScope,
            }));
          } finally {
            release?.();
            refreshedImage = false;
          }
        },
      );
      let draft: AggregateWrite | undefined,
        message = rules.consumeInitialMessage() ?? '',
        closeOnly = false;
      let offer: AppAggregate = aggregate.restore();
      for (;;) {
        const addition = aggregateRowAddition(aggregate);
        const rowAddition = this.#manual(frame, () => addition.state());
        const choices = closeOnly
          ? { header: {}, details: {} }
          : this.#manual(frame, (view) => applicationFieldOptions(view, fn.id));
        const parameters = rules.parameterMap();
        const buttons = aggregateButtons(document, fn, parameters);
        const approvedRemovalRevisions =
          this.#options.aggregateGridDrafts &&
          buttons.some(({ action, enabled }) => enabled && action === 'REMOVE_ROW')
            ? aggregate.approvedRemovalRevisions(offer)
            : undefined;
        const stepId = randomUUID();
        const wait = coordinator.wait(frame.owner, { stepId });
        if (wait.kind !== 'waiting') throw this.#outcomeError('aggregate wait', wait);
        const action = await present({
          stepId,
          dialog: {
            kind: 'aggregate',
            functionId: fn.id,
            title: fn.name,
            message,
            snapshot: { ...offer, rowAddition },
            options: [],
            fields: [],
            previews: offer.previews ?? {},
            previewIntent: aggregate.rowPreviewIntent,
            choices,
            operations: aggregateOperations(document, fn, parameters),
            buttons,
            closingAfterDeleteVeto: closeOnly || undefined,
            removalApproval: true,
            gridRemovalDraft: this.#options.aggregateGridDrafts,
            approvedRemovalRevisions,
            ...(draft && { input: draft }),
          },
        });
        this.#authorize('dispatch', fn.id);
        const resumed = coordinator.resume(frame.owner, { stepId, epoch: wait.retained.epoch });
        if (resumed.kind !== 'resumed') throw this.#outcomeError('aggregate resume', resumed);
        if (action.kind === 'addition' || action.kind === 'preview') {
          if (
            (action.kind === 'preview' && action.action === 'aggregateRow') ||
            (action.kind === 'addition' && action.input.action !== 'cancel')
          )
            settleEdit ??= this.#openCancellationScope(frame, 'aggregate_edit');
          const refresh = () => this.#manual(frame, () => aggregate.restore());
          const makeDraft = (values: { header: RecordValues; rows: AggregateWrite['rows'] }) => ({
            ...values,
            key,
            revision: offer.revision,
            definitionRevision: offer.definitionRevision,
            offerRevision: offer.offerRevision,
          });
          try {
            if (action.kind === 'preview') {
              const row = action.row;
              const staged = {
                ...row,
                header: row.header ?? action.draft.header,
                offerRevision: row.offerRevision ?? action.draft.offerRevision,
              };
              if (action.action === 'aggregateRowPrepare') aggregate.prepareRowPreview(staged);
              else if (action.action === 'aggregateRowDiscard')
                aggregate.discardRowPreview(row.rowId, row.version);
              else {
                const revision = aggregate.acceptRowPreview(staged);
                this.#aggregatePreviewOwners.add(frame.owner);
                try {
                  const preview = await aggregate.previewRowAsync(
                    row.rowId,
                    row.version,
                    row.values,
                    staged.header,
                    revision,
                    action.draft.rows,
                  );
                  addition.observePreview(row.rowId, preview);
                } finally {
                  this.#aggregatePreviewOwners.delete(frame.owner);
                }
              }
              offer = refresh();
              draft = makeDraft(action.draft);
            } else {
              const operation = action.input;
              // Publish candidate draft changes only after the addition owner accepts them.
              if (operation.action === 'prompt' && !operation.filter)
                draft = makeDraft(operation.draft);
              aggregate.finishRowPreview();
              const state = await (async () => {
                switch (operation.action) {
                  case 'list':
                    return addition.list(operation);
                  case 'select':
                    return addition.select(operation);
                  case 'cancel':
                    return addition.cancel(operation.offerId);
                  case 'prompt': {
                    const call = await addition.preparePrompt(operation);
                    const diagnosticsBefore = this.#diagnostics.length;
                    const child = await this.#invoke(call.functionId, () => call.parameters, frame);
                    this.#assertPromptReturned(child);
                    if (this.#diagnostics.length > diagnosticsBefore)
                      throw new NativeFunctionDispatchError(this.#diagnostics.at(-1)!);
                    return addition.completePrompt(child.returnMap);
                  }
                  case 'call': {
                    const call = addition.prepareCall(operation.button, operation.draft);
                    draft = makeDraft(operation.draft);
                    const child = await this.#invoke(call.functionId, () => call.parameters, frame);
                    if (child.caughtScriptError)
                      throw new StorageError(child.caughtScriptError, 422);
                    const route = child.returnMap.RETURN_TO;
                    if (typeof route === 'string' && route && route !== fn.id) {
                      // XF310.java:2368–2424 still runs mapped-row setup/BC after
                      // returnTo. Keep the host edit alive for that wait only;
                      // the routed exit below discards the provisional tail.
                      try {
                        await addition.complete(call.action, {
                          ...child.returnMap,
                          RETURN_TO: fn.id,
                        });
                      } catch (error) {
                        if (
                          isTerminalHostError(error) ||
                          !(error instanceof StorageError) ||
                          error.status !== 422
                        )
                          throw error;
                        this.#logs.push(boundedConsoleText(error.message).text);
                      }
                      return { returnTo: route };
                    }
                    return addition.complete(call.action, { ...child.returnMap, RETURN_TO: fn.id });
                  }
                  case 'finish':
                    throw new StorageError('共通行追加では返信の二重受取はできません。', 422);
                }
              })();
              if (state.returnTo) {
                endEdit(true);
                rules.routeReturnTo(state.returnTo);
                return readResult();
              }
              offer = refresh();
              if (state.draft) draft = makeDraft(state.draft);
            }
            if (closing) {
              endEdit(true);
              return readResult();
            }
            message = '';
          } catch (error) {
            if (this.#failure || isTerminalHostError(error)) throw this.#failure ?? error;
            if (
              !(error instanceof NativeFunctionDispatchError) &&
              (!(error instanceof StorageError) || ![409, 422].includes(error.status))
            )
              throw error;
            offer = refresh();
            if (
              action.kind === 'addition' &&
              action.input.action === 'prompt' &&
              !action.input.filter
            )
              draft = makeDraft(action.input.draft);
            message = error.message;
          }
          continue;
        }
        aggregate.finishRowPreview();
        if (action.kind === 'exit' || action.kind === 'menu' || action.kind === 'reload')
          endEdit(true);
        if (action.kind === 'reload' && this.#options.aggregateGridDrafts && frame.depth === 0) {
          const refreshed = coordinator.refreshCleanRoot(frame.owner);
          if (refreshed.kind !== 'rewound' && refreshed.kind !== 'skipped')
            throw this.#outcomeError('aggregate image refresh', refreshed);
          refreshedImage = refreshed.kind === 'rewound';
        }
        let result: RetainedAggregateActionResult;
        if (action.kind === 'delete' && !action.confirm) {
          const submitted = action.input();
          const confirm = {
            kind: 'option' as const,
            title: '見出し削除の確認',
            message: '削除予定の明細と見出しを削除しますか？残る参照がある場合は削除できません。',
            options: ['削除する', '削除しない'],
            fields: [],
          };
          const choice = await this.#dialogWait(frame, confirm, (reply) =>
            validateBorrowedScriptReply(confirm, reply),
          );
          result =
            choice.cancel || choice.choice !== 0
              ? { kind: 'declined' }
              : await act({ ...action, confirm: async () => true });
          if (result.kind !== 'closed')
            draft = this.#manual(frame, () => aggregate.restoreDraft(submitted));
        } else result = await act(action);
        if (result.kind === 'closed') {
          endEdit(false);
          return result.result;
        }
        message =
          result.kind === 'declined'
            ? '削除を取り消しました。'
            : 'error' in result
              ? (result.error?.message ?? '')
              : '';
        if (result.kind === 'reloaded') {
          draft = undefined;
          offer = result.offer;
        }
        if (result.kind === 'removal') {
          offer = result.offer;
          draft = result.input;
          if (action.kind === 'check' && !result.error)
            message = '入力内容を確認しました。まだ保存していません。';
        }
        if (result.kind === 'vetoed') {
          offer = result.offer;
          closeOnly = result.closeOnly;
        }
        if (
          result.kind === 'refused' &&
          action.kind === 'save' &&
          ((this.#options.aggregateGridDrafts && result.error.status === 409) ||
            isAggregateCheckDiagnostic(result.error))
        ) {
          const submitted = action.input();
          offer = this.#manual(frame, () => aggregate.restore());
          draft = this.#manual(frame, () => aggregate.restoreDraft(submitted));
        }
      }
    } finally {
      try {
        endEdit(true);
      } finally {
        retained.close();
      }
    }
  }

  async #invokeRetainedAdapter(
    adapter: BorrowedChildAdapter,
    fn: ModelFunction,
    frame: BorrowedFrame,
    input: ScriptParameters,
    transfer?: MapTransfer,
  ) {
    let registration: ReturnType<RegisterRetainedCheck> | undefined;
    let admitting = true;
    try {
      return await adapter(fn, frame, input, transfer, (main, sublist) => {
        if (!admitting || registration)
          throw terminalHostError(new Error('Retained CHECK frame already registered or expired.'));
        return (registration = this.#registerRetainedCheck(
          frame,
          fn,
          input,
          transfer,
          main,
          sublist,
        ));
      });
    } finally {
      admitting = false;
      registration?.close();
    }
  }

  /** One registered rule VM for the lifetime of a retained CHECK adapter.
   * The caller cannot supply an unrelated/legacy VM as the CHECK program. */
  #registerRetainedCheck(
    frame: BorrowedFrame,
    fn: ModelFunction,
    input: ScriptParameters,
    transfer: MapTransfer | undefined,
    main: OwnerClose,
    sublist?: OwnerClose,
  ): ReturnType<RegisterRetainedCheck> {
    const { coordinator, document } = this.#options;
    const owns = (receiver: OwnerClose, kind: OwnerClose['kind']) =>
      receiver.kind === kind &&
      receiver.transaction?.coordinator === coordinator &&
      receiver.transaction.owner === frame.owner;
    if (
      !['XF200', 'XF110', 'XF310'].includes(fn.type) ||
      !owns(main, fn.type) ||
      (fn.type === 'XF110' ? !sublist || !owns(sublist, 'XF110_SubList') : !!sublist)
    )
      throw this.#terminal(new Error('Unregistered retained CHECK owner.'));
    const db = this.#manual(frame, (view) => {
      this.#assertCommitView(view);
      if (!view.isTransaction || TableEvaluators.inOperation(view))
        throw terminalHostError(
          new Error('Retained CHECK requires a non-legacy transaction view.'),
        );
      return view;
    });
    const bound = Object.freeze({ ...frame, checkView: db });
    const projection = new RegisteredOfferProjection(coordinator, frame.owner, document);
    const rules = new RuleExecution(
      db,
      document,
      fn.id,
      input,
      transfer,
      undefined,
      { main, sublist },
      projection,
      undefined,
      undefined,
      this.#options.aggregate && fn.type === 'XF310'
        ? {
            withView: (read) =>
              this.#manual(bound, (view) => {
                authorizeConnection(view);
                return read(view);
              }),
            classify: (view, request) => this.#options.classifyOperator(view, document, request),
            takeDispatchError: () => undefined,
          }
        : undefined,
    );
    const independent = this.#independentFor(frame);
    const statementLog = (message: string) => {
      this.#logs.push(boundedConsoleText(message).text);
      if (this.#logs.length > 200) this.#logs.shift();
    };
    if (independent) rules.bindIndependentOperators(independent, statementLog);
    rules.onEvaluatorStatementDiagnostic = statementLog;
    let active = false;
    let closed = false;
    let aggregateRetained = false;
    let aggregateEnded = false;
    let closeOnly = false;
    const idle = () => {
      if (closed || active || aggregateEnded) {
        const error = new Error('Retained owner is not idle.');
        throw aggregateRetained ? this.#terminal(error) : terminalHostError(error);
      }
    };
    const assertNotVetoed = (action: string) => {
      if (closeOnly)
        throw this.#terminal(
          new StorageError(
            `Web では XF310 の見出し削除が拒否された後の終了待ち状態で ${action} は実行できません。未確定の変更を取り消します。`,
            422,
          ),
        );
    };
    return Object.freeze({
      rules,
      run: async <T>(program: RetainedCheckProgram<T>) => {
        idle();
        assertNotVetoed('CHECK');
        active = true;
        try {
          const result = await this.#retainedCheck(
            bound,
            db,
            rules,
            projection,
            main,
            sublist,
            program,
          );
          if (aggregateRetained && result.kind === 'closed') aggregateEnded = true;
          return result;
        } finally {
          active = false;
        }
      },
      retainAggregate: (aggregate, isClosing, reload) => {
        idle();
        if (
          aggregateRetained ||
          main.kind !== 'XF310' ||
          aggregate.rules !== rules ||
          aggregate.db !== db ||
          aggregate.functionId !== fn.id ||
          isClosing()
        )
          throw this.#terminal(new Error('Invalid retained XF310 action frame.'));
        this.#manual(bound, authorizeConnection);
        aggregateRetained = true;
        return async (action) => {
          idle();
          if (action.kind === 'after-veto') {
            assertNotVetoed(action.operation);
            throw this.#terminal(new Error('Expected a close-only aggregate.'));
          }
          if (action.kind !== 'exit' && action.kind !== 'menu')
            assertNotVetoed(
              action.kind === 'save'
                ? 'UPDATE'
                : action.kind === 'check'
                  ? 'CHECK'
                  : action.kind === 'remove' || action.kind === 'stage-removal'
                    ? 'REMOVE_ROW'
                    : action.kind === 'reload'
                      ? 'RELOAD'
                      : 'DELETE',
            );
          active = true;
          try {
            if (action.kind === 'reload') {
              if (!reload)
                throw this.#terminal(new Error('XF310 aggregate reload is not registered.'));
              this.#authorize('dispatch', fn.id);
              this.#manual(bound, authorizeConnection);
              const refreshed = await reload(aggregate);
              if (!(refreshed instanceof AggregateFrame)) {
                aggregateEnded = true;
                return { kind: 'closed', result: refreshed };
              }
              aggregate = refreshed;
              return { kind: 'reloaded', offer: aggregate.restore() };
            }
            const result =
              action.kind === 'remove' || action.kind === 'stage-removal' || action.kind === 'check'
                ? await this.#retainedRemove(
                    bound,
                    fn,
                    aggregate,
                    projection,
                    main,
                    isClosing,
                    action,
                  )
                : await this.#retainedAggregateAction(
                    bound,
                    aggregate,
                    projection,
                    main,
                    isClosing,
                    action,
                  );
            if (result.kind === 'closed') aggregateEnded = true;
            else if (result.kind === 'vetoed') closeOnly = result.closeOnly;
            return result;
          } catch (error) {
            throw this.#terminal(error);
          } finally {
            active = false;
          }
        };
      },
      close: () => {
        if (closed) return;
        if (active) throw this.#terminal(new Error('Cannot close an active retained CHECK.'));
        closed = true;
        try {
          projection.close();
        } finally {
          rules.close();
        }
      },
    });
  }

  /** XF310 action tail. The registered frame, not the return code, supplies the
   * native closing flag. Returning a closed Map never itself settles the SQL. */
  async #retainedAggregateAction(
    bound: BorrowedFrame,
    frame: AggregateFrame,
    projection: RegisteredOfferProjection,
    receiver: OwnerClose,
    isClosing: () => boolean,
    action: Exclude<
      RetainedAggregateAction,
      | RetainedAggregateEdit
      | { kind: 'remove' | 'stage-removal' | 'check' | 'reload' | 'after-veto' }
    >,
  ): Promise<RetainedAggregateActionResult> {
    const { db, rules, functionId } = frame;
    const authorize = () => {
      this.#authorize('dispatch', functionId);
      projection.authorize();
      this.#manual(bound, (view) => this.#assertCommitView(view));
    };
    const rewind = () => {
      this.#rewind(bound);
      authorize();
    };
    const commit = async () => {
      // A retained DELETE reached from an atomic Evaluator write belongs to
      // that operation. The outer scope either discards the CHECK or publishes
      // the complete write; this child cannot publish only its own prefix.
      if (action.kind === 'delete' && this.#evaluatorChildDepth) return;
      await this.#commit(bound, { kind: 'native-automatic', decision: 'commit' });
      authorize();
    };
    const onFault = (error: Error) => {
      rewind();
      rules.signalOwnerClose(receiver, { origin: 'native-catch', error });
      const message = boundedConsoleText(error.message).text;
      this.#diagnostics.push(message);
    };
    const close = (edits?: ScriptParameters): RetainedAggregateActionResult => {
      const maps = projectRetainedCheck(db, projection, () => {
        if (edits?.RETURN_CODE === '20')
          return this.#prepareAggregateWriteReturn(rules, functionId, 'updated');
        if (edits?.RETURN_TO === 'MENU') rules.routeReturnTo('MENU');
        const snapshot = rules.snapshotMaps(true);
        validateReturnMap(snapshot.returnMap, functionId);
        return snapshot;
      });
      return {
        kind: 'closed',
        result: { ...maps, normalErrorReturn: maps.returnMap.RETURN_CODE === '99' },
      };
    };
    authorize();
    if (action.kind === 'exit' || action.kind === 'menu')
      return close(action.kind === 'menu' ? { RETURN_TO: 'MENU' } : undefined);
    if (action.kind === 'delete') {
      if (!action.confirm)
        throw terminalHostError(new Error('Retained DELETE requires confirmation.'));
      const confirmed = await action.confirm();
      authorize();
      if (!confirmed) return { kind: 'declined' };
    }
    let recover: (() => void) | undefined;
    let reachedWrite = false;
    let statementRejected = false;
    let ending: Awaited<ReturnType<AggregateFrame['writeRetained']>>;
    try {
      const input = action.input();
      authorize();
      const fn = this.#options.document.functions.find(({ id }) => id === functionId)!;
      if (this.#options.aggregateGridDrafts && bound.depth === 0 && action.kind === 'save') {
        const offer = frame.snapshot;
        const detail = fn.details.find(({ id }) => id === offer.detailId);
        const rows = [
          { table: fn.table, key: offer.header.key },
          ...(detail ? offer.rows.map(({ key }) => ({ table: detail.table, key })) : []),
        ].filter(({ table }) =>
          this.#options.document.tables.some(
            ({ id, attributes }) => id === table && !attributes.DB,
          ),
        );
        this.#options.assertAggregateOffer?.(rows);
      }
      ending = await frame.writeRetained(
        action.kind,
        input,
        {
          stagedRemoval: this.#options.aggregateGridDrafts,
          beforePersistence: () => {
            reachedWrite = true;
          },
          onReferenceFault: (error) => {
            if (!isRuleBodyError(error) || isTerminalHostError(error) || projection.failure)
              throw error;
            onFault(error);
          },
          onStatementRejected: (error) => {
            statementRejected = true;
            onFault(error);
          },
        },
        (work) => {
          recover = work;
        },
      );
    } catch (error) {
      if (this.#failure || projection.failure || isTerminalHostError(error))
        throw this.#failure ?? projection.failure ?? error;
      authorize();
      if (error instanceof AggregateDeleteVeto && action.kind === 'delete') {
        // XF310:1942–1946: the veto discards detail AD and prior pending
        // caller SQL but is not an owner return. Only new actions are gated.
        rewind();
        const offer = projectRetainedCheck(db, projection, () => {
          recover?.();
          return frame.restore();
        });
        return { kind: 'vetoed', error, closeOnly: isClosing() || statementRejected, offer };
      }
      if (isRuleBodyError(error)) {
        // No offer reconciliation is run for an ended owner.
        onFault(error);
        return close();
      }
      if (reachedWrite || !(error instanceof StorageError) || ![409, 422].includes(error.status))
        throw error;
      const diagnostic = isAggregateCheckDiagnostic(error);
      if (isClosing()) {
        if (!diagnostic) throw error; // A Web admission refusal is not a native action tail.
        rewind();
        return close();
      }
      projectRetainedCheck(db, projection, () => recover?.());
      if (diagnostic) {
        projectRetainedCheck(db, projection, () =>
          validateReturnMap(rules.snapshotMaps(true).returnMap, functionId),
        );
        await commit(); // Native update validation can reach the tail without any generated write.
      }
      return { kind: 'refused', error };
    }
    authorize();
    if (ending === 'head-rejected') {
      // UPDATE's count branch rewound and set closing; its enclosing tail
      // also rolls back. DELETE ends at its count branch (1756/1764 vs 1942).
      if (action.kind === 'save') rewind();
      return close();
    }
    // :1752 stamps 20 once AU has returned, even if :1764 rolls back.
    // DELETE instead always checkpoints when AD returns, then closes (:1934).
    if (ending === 'updated' && (isClosing() || statementRejected)) {
      rewind();
      return close({ RETURN_CODE: '20' });
    }
    const result = projectRetainedCheck(db, projection, () =>
      this.#prepareAggregateWriteReturn(rules, functionId, ending),
    );
    await commit();
    // Never enter the retiring VM or re-encode its Maps after commit. Applying
    // the prepared graph in the caller is the first observable close-time edit.
    if (ending === 'updated' && bound.depth === 0) {
      result.aggregateSaved = true;
      result.aggregateKey = frame.snapshot.header.key;
    }
    return { kind: 'closed', result };
  }

  #prepareAggregateWriteReturn(
    rules: RuleExecution,
    functionId: string,
    ending: 'updated' | 'deleted',
  ): BorrowedReturn {
    return this.#prepareRetainedWriteReturn(
      rules,
      functionId,
      ending === 'deleted' ? '30' : '20',
      ending === 'deleted',
      false,
      '一括編集',
    );
  }

  #prepareRetainedWriteReturn(
    rules: RuleExecution,
    functionId: string,
    code: ScriptParameters[string],
    preserve99 = false,
    only00 = false,
    screen = '単票',
  ): BorrowedReturn {
    using packet = rules.retainedReturnExpression`((ending, preserve99, only00) => {
      const mapSlot = (key) => {
        const slot = __wireDescriptor(instance, key);
        if (!slot || !__wireHasOwn(slot, 'value') || !__isScriptMap(slot.value))
          __transportRefusal('Call wire: ' + key + ' must be a Map');
        return slot.value;
      };
      const maps = {__proto__:null, parmMap:mapSlot('parmMap'), returnMap:mapSlot('returnMap')};
      const map = maps.returnMap, data = __mapBacking(map), key = 'RETURN_CODE';
      const prior = __wireDescriptor(data, key);
      const epoch = __wireDescriptor(map, 'version');
      let staged = false;
      try {
        // Strict inspection runs before the finalizer. Only the capture sees
        // the temporary own-slot edit, including any aliases to this Map.
        const snapshot = __snapshotMaps(() => maps, () => {
          const code = prior && __wireHasOwn(prior, 'value') ? prior.value : undefined;
          if (only00 && code !== '00') return;
          if (preserve99) {
            const long = __isLongBox(code);
            if (code == null || (typeof code === 'number' && !__wireFinite(code)) ||
                (!__arrayIncludes(['string', 'number', 'boolean'], typeof code) && !long))
              __transportRefusal('RETURN_CODE must be a non-null scalar (key missing, null or invalid).');
            if (code === '99' || (long && __wireDescriptor(code, 'text').value === '99')) return;
          }
          __putHostMapKey(map, key, ending);
          staged = true;
        }, true);
        return __hostWireJSON({__proto__:null, ...snapshot,
          normalErrorReturn:snapshot.returnMap.RETURN_CODE === '99'});
      } finally {
        if (staged) {
          if (prior) __wireDefine(data, key, {__proto__:null, ...prior});
          else {
            delete data[key];
            __wireDefine(map, 'version', {__proto__:null, value:epoch.value});
          }
        }
      }
    })(${code},${preserve99},${only00})`;
    const vm = packet.owner?.context;
    if (!vm) throw terminalHostError(new Error('Missing retained write transfer context.'));
    const text = primitiveGuestString(vm, packet);
    // The exact expanded packet, not just the deduplicated graph, must fit
    // within the VM's transfer budget before requesting the checkpoint.
    if (Buffer.byteLength(text, 'utf8') > 16 * 1024 * 1024)
      throw webLimitRefusal(`${screen}の戻り値が転送上限を超えました。`);
    const snapshot = JSON.parse(text) as BorrowedReturn;
    const result = {
      ...snapshot,
      returnMap: hostReturnMap(snapshot.returnMap, snapshot.graph?.returned),
    };
    validateReturnMap(result.returnMap, functionId);
    this.#preparedWriteReturns.set(result, text);
    return result;
  }

  /** A retained CHECK can carry an ordered sequence of native removal
   * gestures. Each Yes settles its own CHECK before the next BD can run. */
  async #retainedRemove(
    bound: BorrowedFrame,
    fn: ModelFunction,
    frame: AggregateFrame,
    projection: RegisteredOfferProjection,
    receiver: OwnerClose,
    isClosing: () => boolean,
    action: Extract<RetainedAggregateAction, { kind: 'remove' | 'stage-removal' | 'check' }>,
  ): Promise<RetainedAggregateActionResult> {
    const { db, rules, functionId } = frame;
    const authorize = () => {
      this.#authorize('dispatch', functionId);
      projection.authorize();
      this.#manual(bound, (view) => this.#assertCommitView(view));
      frame.assertDefinition();
    };
    const maps = () =>
      projectRetainedCheck(db, projection, () => {
        const result = rules.snapshotMaps(true);
        validateReturnMap(result.returnMap, functionId);
        return { ...result, normalErrorReturn: result.returnMap.RETURN_CODE === '99' };
      });
    const fault = (phase: 'reference' | 'summary', error: RuleScriptError) => {
      if (phase === 'reference') this.#rewind(bound);
      authorize();
      rules.signalOwnerClose(receiver, { origin: 'native-catch', error });
      this.#diagnostics.push(boundedConsoleText(error.message).text);
    };
    authorize();
    const { parameters } = maps();
    const { document, coordinator } = this.#options;
    const operations = aggregateOperations(document, fn, parameters);
    const removalButtons = aggregateButtons(document, fn, parameters).filter(
      (button) => button.action === 'REMOVE_ROW' && button.enabled,
    );
    if (action.kind === 'check' && !operations.check)
      return { kind: 'refused', error: new StorageError('CHECK は無効です。', 422) };
    if (
      (action.kind === 'remove' || action.kind === 'stage-removal') &&
      (!operations.remove ||
        (action.kind === 'stage-removal'
          ? removalButtons.length > 0
          : action.source !== undefined &&
            !removalButtons.some((button) => button.id === action.source)))
    )
      return {
        kind: 'refused',
        error: new StorageError('この一括編集では REMOVE_ROW を実行できません。', 422),
      };
    const runCheck = async (
      next: AggregateWrite,
      check: Parameters<AggregateFrame['validateRetainedCheck']>[2],
      approved: boolean,
    ): Promise<RetainedAggregateActionResult> => {
      const offer = () => ({ offer: frame.restore(), input: frame.restoreDraft(next) });
      const result = await this.#retainedCheck(
        bound,
        db,
        rules,
        projection,
        receiver,
        undefined,
        {
          isClosing,
          validate: (controls) => controls.validateAggregate(frame, next),
          offer,
        },
        check,
      );
      if (result.kind === 'closed') return result;
      if (result.kind === 'checked') return { kind: 'removal', approved, ...result.offer };
      if (!isAggregateCheckDiagnostic(result.error)) return result;
      return { kind: 'removal', approved, ...offer(), error: result.error };
    };
    const one = async (
      draft: AggregateWrite,
      rowIndex: number,
      prepared: Awaited<ReturnType<AggregateFrame['prepareRetainedRemoval']>>,
      assertFresh?: () => void,
    ): Promise<RetainedAggregateActionResult> => {
      if (!prepared.diagnostic) {
        authorize();
        const offerRevision = frame.offerRevision;
        const rowNumber = draft.rows
          .slice(0, rowIndex + 1)
          .filter(({ operation }) => operation !== 'delete').length;
        const dialog = Object.freeze<AggregateRemovalApprovalDialog>({
          kind: 'aggregateRemovalApproval',
          functionId,
          approvalId: randomUUID(),
          revision: prepared.revision,
          rowNumber,
          rowKind: prepared.rowKind,
          title: '明細行削除の確認',
          message:
            `明細行 ${rowNumber} を保存前の明細から削除しますか？` +
            (this.#options.aggregateGridDrafts
              ? ' 確定前に入力確認・保存で削除ルールを検査します。'
              : ''),
          options: [],
          fields: [],
        });
        const step = {
          stepId: randomUUID(),
          approvalId: dialog.approvalId,
          revision: dialog.revision,
        };
        if (this.#removalApproval)
          throw terminalHostError(new Error('A removal approval is already waiting.'));
        const waiting = coordinator.wait(bound.owner, step);
        if (waiting.kind !== 'waiting') throw this.#outcomeError('removal wait', waiting);
        const continuation = deferred<boolean>();
        this.#removalApproval = {
          frame: bound,
          step: { ...step, epoch: waiting.retained.epoch },
          current: () => frame.offerRevision === offerRevision,
          assertFresh: () => {
            assertFresh?.();
            if (!this.#options.assertAggregateOffer) return;
            const detail = fn.details[0];
            const row = draft.rows[rowIndex];
            this.#options.assertAggregateOffer([
              { table: fn.table, key: draft.key },
              ...(detail && row?.key ? [{ table: detail.table, key: row.key }] : []),
            ]);
          },
          continuation,
        };
        this.#emit({
          kind: 'removal-approval',
          pending: Object.freeze({ stepId: step.stepId, dialog }),
        });
        const approve = await continuation.promise;
        authorize();
        if (approve) {
          const { input: next, check } = prepared.approve(isClosing());
          return runCheck(next, check, true);
        }
      }
      // No (or CURRENT with a nonzero count) has no automatic CHECK tail.
      // In the AS catch case B is still real pending work for the caller.
      if (isClosing()) return { kind: 'closed', result: maps() };
      return {
        kind: 'removal',
        approved: false,
        ...projectRetainedCheck(db, projection, prepared.reconcile),
        error: prepared.diagnostic,
      };
    };
    try {
      if (action.kind === 'remove' || action.kind === 'stage-removal') {
        const { aggregate, rowIndex } = structuredClone(action.input());
        authorize();
        const prepared = await frame.prepareRetainedRemoval(
          aggregate,
          rowIndex,
          fault,
          this.#options.aggregateGridDrafts,
        );
        if (action.kind === 'stage-removal' && !prepared.diagnostic) {
          const { input } = prepared.approve(false);
          return {
            kind: 'removal',
            approved: false,
            offer: frame.restore(),
            input: frame.restoreDraft(input),
          };
        }
        return await one(aggregate, rowIndex, prepared);
      }
      const { aggregate, removeNewRows = [] } = structuredClone(action.input());
      authorize();
      if (
        (removeNewRows.length || aggregate.rows.some(({ operation }) => operation === 'delete')) &&
        !operations.remove
      )
        return { kind: 'refused', error: new StorageError('REMOVE_ROW は無効です。', 422) };
      if (action.gridDraft) {
        if (!this.#options.aggregateGridDrafts || removeNewRows.length)
          return {
            kind: 'refused',
            error: new StorageError('この入力確認は利用できません。', 422),
          };
        return await runCheck(aggregate, undefined, false);
      }
      const batch = frame.prepareRetainedRemovalBatch(aggregate, removeNewRows);
      let input = batch.input;
      if (!batch.indices.length) return await runCheck(input, batch.check, false);
      let dropped = 0;
      let last: Extract<RetainedAggregateActionResult, { kind: 'removal' }> | undefined;
      for (const index of batch.indices) {
        const rowIndex = index - dropped;
        let prepared: Awaited<ReturnType<AggregateFrame['prepareRetainedRemoval']>>;
        try {
          prepared = await batch.prepare(input, rowIndex, fault);
        } catch (error) {
          // The latest projected input already reflects settled gestures. A
          // later admission refusal must not send the original draft back.
          if (
            last &&
            error instanceof StorageError &&
            error.status === 422 &&
            !isClosing() &&
            !this.#failure &&
            !projection.failure &&
            !isTerminalHostError(error)
          )
            return { ...last, error };
          throw error;
        }
        const result = await one(input, rowIndex, prepared, () => {
          authorize();
          batch.check.assertSameWriter();
        });
        if (result.kind !== 'removal') return result;
        dropped += input.rows.length - result.input.rows.length;
        input = result.input;
        last = result;
      }
      return last!;
    } catch (error) {
      if (this.#failure || projection.failure || isTerminalHostError(error))
        throw this.#failure ?? projection.failure ?? error;
      if (error instanceof StorageError && [409, 422].includes(error.status) && !isClosing())
        return { kind: 'refused', error };
      throw error;
    }
  }

  /** Retained record, SubList and aggregate CHECK share the transaction seam,
   * but only SubList and XF310 nominate a normal automatic checkpoint. */
  async #retainedCheck<T>(
    bound: BorrowedFrame,
    db: DatabaseSync,
    rules: RuleExecution,
    projection: RegisteredOfferProjection,
    main: OwnerClose,
    sublist: OwnerClose | undefined,
    { isClosing, validate, offer }: RetainedCheckProgram<T>,
    removal?: Parameters<AggregateFrame['validateRetainedCheck']>[2],
  ): Promise<RetainedCheckResult<T>> {
    const receiver = sublist ?? main;
    const { functionId } = bound;
    const { document } = this.#options;
    const authorize = () => {
      this.#authorize('dispatch', functionId);
      projection.authorize();
      this.#manual(bound, (view) => this.#assertCommitView(view));
    };
    const maps = (): BorrowedReturn => {
      const result = rules.snapshotMaps(true);
      validateReturnMap(result.returnMap, functionId);
      return { ...result, normalErrorReturn: result.returnMap.RETURN_CODE === '99' };
    };
    let validating = true;
    let recoverAggregate: (() => void) | undefined;
    let validatedAggregate = false;
    const reconcile = () => {
      const recover = recoverAggregate;
      recoverAggregate = undefined;
      recover?.();
    };
    const isRecoverable = (error: unknown): error is StorageError =>
      error instanceof StorageError && (error.status === 409 || error.status === 422);
    const closed = (): RetainedCheckResult<T> => {
      // An ordinary recovery getter cannot replace a native close. Still run
      // recovery on the replacement epoch, where a terminal refusal stays fatal.
      try {
        if (recoverAggregate) projectRetainedCheck(db, projection, reconcile);
      } catch (error) {
        if (this.#failure || projection.failure || isTerminalHostError(error))
          throw this.#failure ?? projection.failure ?? error;
        if (!isRecoverable(error)) throw error;
      }
      if (sublist?.lastSignal) {
        // SubList CHECK does not overwrite ERROR with UPDATE. NEXT consumes
        // ERROR on the main receiver only after the SubList's SQL tail.
        rules.setBatchEditing(false);
        rules.signalOwnerClose(main, { origin: 'sublist-error' });
      }
      return { kind: 'closed', result: projectRetainedCheck(db, projection, maps) };
    };
    const guestTurn = () => {
      if (!validating) throw terminalHostError(new Error('Expired retained CHECK rule turn.'));
      try {
        if (projection.serializing) throw new Error('Not an active retained CHECK rule turn.');
        authorize();
      } catch (error) {
        throw this.#terminal(error);
      }
    };
    const controls: RetainedCheckControls = Object.freeze({
      validateAggregate: async (frame, input) => {
        guestTurn();
        if (
          receiver.kind !== 'XF310' ||
          validatedAggregate ||
          frame.rules !== rules ||
          frame.db !== db ||
          frame.functionId !== functionId
        )
          throw this.#terminal(new Error('Invalid retained aggregate CHECK frame.'));
        validatedAggregate = true;
        await frame.validateRetainedCheck(
          input,
          (recover) => {
            recoverAggregate = recover;
          },
          removal,
          this.#options.aggregateGridDrafts,
        );
      },
      callXf000: async (functionId, parameters = {}, transfer) => {
        guestTurn();
        try {
          if (
            !document.functions.some((child) => child.id === functionId && child.type === 'XF000')
          )
            throw terminalHostError(
              new Error('Retained CHECK host callback requires an XF000 child.'),
            );
          const result = await this.#invoke(
            functionId,
            () => readCallWireParameters(parameters),
            bound,
            transfer,
          );
          authorize();
          return result;
        } catch (error) {
          throw this.#terminal(error);
        }
      },
      commit: async () => {
        guestTurn();
        try {
          projectRetainedCheck(db, projection, maps);
          await this.#commit(bound);
          authorize();
        } catch (error) {
          throw this.#terminal(error);
        }
      },
      rewind: () => {
        guestTurn();
        try {
          this.#rewind(bound);
          authorize();
        } catch (error) {
          throw this.#terminal(error);
        }
      },
    });
    try {
      authorize();
      if ((receiver.kind === 'XF110_SubList') !== rules.inBatchEditing)
        throw new Error('Retained CHECK does not own the active rule receiver.');
      let bodyFault: RuleScriptError | undefined;
      let diagnostic: StorageError | undefined;
      let refusal: StorageError | undefined;
      try {
        await validate(controls);
      } catch (error) {
        if (this.#failure || projection.failure || isTerminalHostError(error))
          throw this.#failure ?? projection.failure ?? error;
        if (isRuleBodyError(error)) bodyFault = error;
        // XF310 wraps genuine native validation exits. A general input or
        // serializer refusal does not nominate a normal CHECK checkpoint.
        else if (
          (receiver.kind === 'XF310' && isAggregateCheckDiagnostic(error)) ||
          (receiver.kind !== 'XF310' && error instanceof FieldValidationError)
        )
          diagnostic = error;
        else if (isRecoverable(error)) refusal = error;
        else throw error;
      } finally {
        validating = false;
      }
      authorize();
      if (bodyFault) {
        // XF310:1771–1776. Rewind before recovery (which may itself refuse).
        this.#rewind(bound);
        authorize();
        rules.signalOwnerClose(receiver, { origin: 'native-catch', error: bodyFault });
        const message = boundedConsoleText(bodyFault.message).text;
        this.#diagnostics.push(message);
        return closed();
      }
      if (!refusal && isClosing()) {
        // XF200 CHECK is not the AC/AU tail (:1581,1684).
        if (receiver.kind !== 'XF200') this.#rewind(bound);
        authorize();
        return closed();
      }
      const sublistError = !!sublist?.lastSignal;
      let result: RetainedCheckResult<T> | { kind: 'sublist-error' };
      try {
        result = projectRetainedCheck(db, projection, () => {
          reconcile();
          if (refusal) return { kind: 'refused', error: refusal };
          maps(); // Validate live Maps before requesting a checkpoint.
          if (sublistError) return { kind: 'sublist-error' };
          if (diagnostic) return { kind: 'refused', error: diagnostic };
          const ready = offer();
          if (ready instanceof Promise)
            throw terminalHostError(new Error('Asynchronous CHECK offer.'));
          return { kind: 'checked', offer: ready };
        });
      } catch (error) {
        if (this.#failure || projection.failure || isTerminalHostError(error))
          throw this.#failure ?? projection.failure ?? error;
        if (isRecoverable(error)) {
          authorize();
          return { kind: 'refused', error };
        }
        throw error;
      }
      authorize();
      if (!refusal && receiver.kind !== 'XF200') {
        // XF310:1764–1769; XF110_SubList:1449–1452. Main's closing flag
        // (not Map99 or SubList ERROR) decides the reached CHECK checkpoint.
        await this.#commit(bound, { kind: 'native-automatic', decision: 'commit' });
        authorize();
      }
      return result.kind === 'sublist-error' ? closed() : result;
    } catch (cause) {
      throw this.#terminal(cause);
    } finally {
      validating = false;
    }
  }

  #openConsole(
    frame: BorrowedFrame,
    fn: ModelFunction,
    mode: BorrowedConsoleMode,
    parameters: ScriptParameters,
    transfer?: MapTransfer,
  ): Promise<{ result: BorrowedReturn; backgroundScheduled: boolean }> {
    const clock = this.#options.consoleClock!;
    const modal = deferred<BorrowedReturn>();
    const calendar = this.#manual(frame, (view) => {
      const { calendarConfigured, offDates } = runtimeSession(view);
      return { calendarConfigured, offDates: [...offDates] };
    });
    const console: BorrowedConsole = {
      mode,
      clock,
      modal,
      calendar,
      visible: true,
      executed: false,
      canStart: true,
      omitted: 0,
      lines: [],
      schedule:
        mode === 'schedule'
          ? {
              time: fn.attributes.TimerOption!,
              repeat: true,
              runNow: false,
              runOnOffDays: false,
              armed: false,
              generation: ++this.#timerGeneration,
              serverNow: clock.now(),
            }
          : undefined,
    };
    // A single task retains the VM. The ordinary call awaits only its modal
    // result; the task may still park a future firing after releasing it.
    this.#consoleLine(
      console,
      fn.attributes.TimerMessage ||
        (mode === 'schedule'
          ? '指定時刻に実行します。開始を押してください。'
          : '開始を押すと処理を実行します。'),
    );
    this.#visibleConsoles.set(frame.id, { fn, console });
    const task = this.#frame(frame, fn, parameters, transfer, console)
      .then(() => {}, modal.reject)
      .finally(() => {
        this.#visibleConsoles.delete(frame.id);
        const marker = frame.timerWrites;
        if (marker) marker.state.markers.delete(marker);
      });
    this.#consoleTasks.add(task);
    void task.then(() => this.#consoleTasks.delete(task));
    return modal.promise.then((result) => ({
      result,
      backgroundScheduled: console.schedule?.armed === true && !this.#retiringConsoles,
    }));
  }

  #waitConsole(
    frame: BorrowedFrame,
    fn: ModelFunction,
    console: BorrowedConsole,
    emit: boolean,
    target: (schedule: ConsoleSchedule) => number,
    admit: (wait?: ConsoleWait, lender?: ConsoleWait) => Error | undefined,
  ) {
    const stepId = randomUUID();
    const { schedule, clock } = console;
    const offer: BorrowedConsoleOffer = Object.freeze({
      id: frame.id,
      functionId: fn.id,
      stepId,
      mode: console.mode,
      title: fn.name,
      visible: console.visible,
      executed: console.executed,
      canStart: console.visible && console.canStart,
      lines: Object.freeze(console.lines.map(({ text }) => text)),
      schedule: schedule && Object.freeze({ ...schedule, serverNow: clock.now() }),
    });
    const wait = console.visible ? { frame, stepId } : undefined;
    if (wait) this.#parkConsole(wait);
    const next = deferred<TimerStep | undefined>();
    this.#consoles.set(frame.id, {
      offer,
      wait,
      next,
      admit: (lender) => admit(wait, lender),
      prepare: (action) => {
        const invalid = (reason: string): never => {
          throw new StorageError(reason, 409);
        };
        switch (action.kind) {
          case 'start': {
            if (!offer.canStart || schedule?.armed) invalid('XF000 console cannot start.');
            if (!schedule) return { action };
            const {
              time = schedule.time,
              repeat = schedule.repeat,
              runNow = schedule.runNow,
              runOnOffDays = schedule.runOnOffDays,
            } = action;
            if (
              typeof time !== 'string' ||
              typeof repeat !== 'boolean' ||
              typeof runNow !== 'boolean' ||
              typeof runOnOffDays !== 'boolean'
            )
              invalid('Invalid XF000 timer settings.');
            const configured = {
              ...schedule,
              time,
              repeat: !runNow && repeat,
              runNow,
              runOnOffDays,
              armed: !runNow,
              target: undefined,
            };
            if (runNow) return { action, schedule: configured };
            try {
              return { action, schedule: { ...configured, target: target(configured) } };
            } catch (cause) {
              throw new StorageError(cause instanceof Error ? cause.message : String(cause), 422);
            }
          }
          case 'due':
            if (
              !schedule?.armed ||
              schedule.generation !== action.generation ||
              schedule.target !== action.target ||
              !(clock.now() >= action.target)
            )
              invalid('XF000 timer target is early or stale.');
            return { action };
          case 'stop':
            if (!schedule?.armed) invalid('XF000 timer is already stopped.');
            return { action };
          case 'exit':
          case 'menu':
          case 'window':
            return { action };
          default:
            return invalid('Unknown XF000 console action.');
        }
      },
    });
    if (emit) this.#emit({ kind: 'console', console: offer });
    return next.promise;
  }

  #parkConsole(wait: ConsoleWait) {
    const waiting = this.#options.coordinator.wait(wait.frame.owner, { stepId: wait.stepId });
    if (waiting.kind !== 'waiting') throw this.#outcomeError('console wait', waiting);
    wait.epoch = waiting.retained.epoch;
  }

  #resumeConsole(wait: ConsoleWait) {
    const { frame, stepId, epoch } = wait;
    if (!epoch) throw new StorageError('XF000 console turn is busy.', 409);
    const outcome = this.#options.coordinator.resume(frame.owner, { stepId, epoch });
    if (outcome.kind === 'refused')
      throw new StorageError('XF000 console turn is ' + outcome.reason + '.', 409);
    wait.epoch = undefined;
    if (outcome.kind !== 'resumed') return this.#outcomeError('console admission', outcome);
  }

  /** Retained XF200 entry, distinct from the public ScriptExecution path. The
   * automatic checkpoint owns the only suspension after generated DML/AC/AU/AD. */
  async #record(
    frame: BorrowedFrame,
    fn: ModelFunction,
    parameters: ScriptParameters,
    transfer: MapTransfer | undefined,
    present: NonNullable<BorrowedXf000Options['record']>,
    rowAdmissionChild: boolean,
  ): Promise<BorrowedReturn> {
    const { coordinator, document, classifyOperator, reserveRecordNumbers } = this.#options;
    const db = this.#manual(frame, (view) => view);
    const bound = Object.freeze({ ...frame, checkView: db, statements: { turn: undefined } });
    const withView = <T>(work: (view: DatabaseSync) => T) => {
      this.#authorize('dispatch', fn.id);
      return this.#manual(bound, (view) => {
        authorizeConnection(view);
        return work(view);
      });
    };
    withView((view) => {
      if (!rowAdmissionChild || !isProvisionalRowAdmission(view)) this.#assertCommitView(view);
    });
    const projection = new RegisteredOfferProjection(coordinator, frame.owner, document);
    const project = <T>(work: () => T) => {
      withView(() => {});
      return projectRetainedCheck(db, projection, work);
    };
    const append = (sink: string[], message: string) => {
      if (message) sink.push(boundedConsoleText(message).text);
      if (sink.length > 200) sink.shift();
    };
    const rewind = () => {
      this.#rewind(bound);
      withView(() => {});
    };
    const wait = async (dialog: ScriptDialog, reference?: BorrowedRecordReference) => {
      withView(() => {});
      const stepId = randomUUID();
      const waiting = coordinator.wait(frame.owner, { stepId });
      if (waiting.kind !== 'waiting') throw this.#outcomeError('record wait', waiting);
      const step = { stepId, epoch: waiting.retained.epoch };
      const queryReference = reference && {
        page: (query: NonNullable<ExecutionReply['query']>) => {
          const resumed = coordinator.resume(frame.owner, step);
          if (resumed.kind !== 'resumed')
            throw this.#outcomeError('record reference query resume', resumed);
          try {
            return reference.page(query);
          } finally {
            const suspended = coordinator.wait(frame.owner, { stepId });
            if (suspended.kind !== 'waiting')
              throw this.#outcomeError('record reference query wait', suspended);
            step.epoch = suspended.retained.epoch;
          }
        },
        admit: reference.admit,
      };
      let refusal: string | undefined;
      const offered = this.#withReportDiagnostic(dialog);
      for (;;) {
        let reply: Awaited<ReturnType<typeof present>>;
        try {
          reply = await present({
            stepId,
            dialog: structuredClone(offered),
            refusal,
            ...(queryReference ? { reference: queryReference } : {}),
          });
          this.#authorize('dispatch', fn.id);
        } catch (cause) {
          if (cause === retireBorrowedWait) throw cause;
          const error = this.#terminal(cause);
          const resumed = coordinator.resume(frame.owner, step);
          if (resumed.kind === 'resumed') this.#failFrame(frame, error);
          else if (resumed.kind === 'terminal') this.#outcomeError('record wait failure', resumed);
          throw error;
        }
        // No resume, SQL, or other reply member read on a stale step. The
        // presenter reports the refusal and keeps the same offer/epoch alive.
        if (Object.getOwnPropertyDescriptor(reply, 'stepId')?.value !== stepId) {
          refusal = '単票の操作は既に終了しているか、応答が古くなっています。';
          continue;
        }
        const resumed = coordinator.resume(frame.owner, step);
        if (resumed.kind !== 'resumed') throw this.#outcomeError('record resume', resumed);
        withView(() => {});
        return reply;
      }
    };
    let record: RecordInvocation | undefined;
    let dispatchError: NativeFunctionDispatchError | undefined;
    let statementRejected = false;
    const receiver = new OwnerClose(
      'XF200',
      (signal) => {
        record!.signalRetainedClose();
        this.#observeNativeClose(fn.id, '99');
        if (signal.origin === 'operator-constructor') append(this.#diagnostics, signal.diagnostic);
        if (signal.origin === 'native-catch') append(this.#diagnostics, signal.error.message);
      },
      { coordinator, owner: frame.owner },
    );
    const closeWithFault = (error: Error) => {
      rewind();
      record!.rules.signalOwnerClose(receiver, { origin: 'native-catch', error });
    };
    const onFault = (error: unknown) => {
      if (
        this.#failure ||
        projection.failure ||
        !isRuleBodyError(error) ||
        isTerminalHostError(error)
      )
        throw this.#failure ?? projection.failure ?? error;
      closeWithFault(error);
    };
    const child = async (id: string, input: ScriptParameters, graph?: MapTransfer) => {
      const result = await this.#invoke(id, () => input, frame, graph);
      withView(() => {});
      return result;
    };
    try {
      const invocation = (record = new RecordInvocation(db, fn.id, parameters, transfer, {
        rules: () =>
          new RuleExecution(
            db,
            document,
            fn.id,
            parameters,
            transfer,
            undefined,
            { main: receiver },
            projection,
            undefined,
            undefined,
            {
              withView,
              classify: (view, request) => classifyOperator(view, document, request),
              sessionNumbers: this.#options.sessionNumbers,
              independent: this.#independentFor(frame),
              takeDispatchError: () => {
                const error = dispatchError;
                dispatchError = undefined;
                return error;
              },
            },
          ),
        onFault,
        onStatementRejected: (error) => {
          statementRejected = true;
          closeWithFault(error);
        },
        project,
        reserveNumbers: this.#options.reserveRecordNumbers
          ? () => this.#options.reserveRecordNumbers!(fn.id)
          : undefined,
      }));
      const { rules } = invocation;
      rules.onGeneratedReadFailure = (message) => append(this.#logs, message);
      const maps = () => {
        const result = rules.snapshotMaps(true);
        validateReturnMap(result.returnMap, fn.id);
        const returnMap = hostReturnMap(result.returnMap, result.graph.returned);
        return { ...result, returnMap, normalErrorReturn: returnMap.RETURN_CODE === '99' };
      };
      const finish = (routed = false) =>
        project(() => {
          const code = invocation.passiveCloseCode();
          return routed || code === '00'
            ? maps()
            : this.#prepareRetainedWriteReturn(rules, fn.id, code, false, true);
        });
      this.#bindRuleTableCopy(rules, bound, () => project(maps));
      await rules.enableAsync(async ({ action, args }) => {
        withView(() => {});
        switch (action) {
          case 'call':
          case 'sessionCall':
            try {
              return (
                this.#sessionLookupFailure(action, args) ??
                (await child(
                  String(args[0]),
                  readCallWireParameters(args[1]),
                  args[2] as MapTransfer,
                ))
              );
            } catch (error) {
              if (action !== 'call' || !(error instanceof NativeFunctionDispatchError)) throw error;
              dispatchError = error;
              return null;
            }
          case 'commit':
            project(maps);
            await this.#commit(bound);
            withView(() => {});
            return null;
          case 'rollback':
            rewind();
            return null;
          case 'dialog':
            return await this.#scriptDialog(bound, args[0]);
          case 'checklist':
          case 'workspaceFile':
            return await this.#auxiliaryDialog(bound, action, args);
          case 'cancel':
            invocation.requestClose();
            if (args[0]) append(this.#logs, String(args[0]));
            return null;
          case 'log':
          case 'status':
            append(this.#logs, String(args[0] ?? ''));
            return null;
          default:
            throw invalidBorrowedControl('XF200', action);
        }
      });
      await invocation.open();
      let callScope: ((discard: boolean) => void) | undefined;
      const settleCall = (discard: boolean) => {
        callScope?.(discard);
        callScope = undefined;
      };
      let message: string | undefined;
      let checked = false;
      while (!invocation.isClosing) {
        const dialog = project(() => invocation.dialog(message, checked ? 'success' : 'error'));
        const reply = await wait(dialog);
        if (reply.cancel || reply.menu) {
          settleCall(true);
          if (reply.menu) rules.routeReturnTo('MENU');
          break;
        }
        const action = reply.action ?? 'save';
        let settleAttempt: ((discard: boolean) => void) | undefined;
        const settleRecordAction = (discard: boolean) => {
          if (!settleAttempt) return;
          const settle = settleAttempt;
          settleAttempt = undefined;
          settle(discard);
        };
        let ending: ScriptParameters | null;
        try {
          checked = false;
          message = '';
          project(() => invocation.acceptReply(reply, dialog));
          if (action === 'recordTab') {
            invocation.selectTab(reply.source ?? '');
            continue;
          }
          if (action === 'recordList') {
            project(() => invocation.chooseList(reply.source ?? '', reply.choice));
            continue;
          }
          if (action === 'recordZip') {
            invocation.lookupZip(reply.source ?? '');
            continue;
          }
          if (action === 'call' || action === 'recordButton') {
            const target = project(() => invocation.callTarget(reply.source ?? ''));
            callScope ??= this.#openCancellationScope(bound, 'record_call');
            const result = await child(target.functionId, target.parameters);
            const called = await invocation.afterCall(result.returnMap);
            if (called.close) {
              settleCall(false);
              return finish(true);
            }
            message = listChildMessage(result.returnMap);
            continue;
          }
          if (action === 'prompt' || action === 'selectionPrompt') {
            const source = reply.source ?? '';
            const target = project(() => invocation.selection('prompt', source));
            const diagnosticsBefore = this.#diagnostics.length;
            const result = await child(target.functionId, target.parameters);
            this.#assertPromptReturned(result);
            if (this.#diagnostics.length > diagnosticsBefore)
              throw new NativeFunctionDispatchError(this.#diagnostics.at(-1)!);
            const { RETURN_TO, ...rest } = result.returnMap;
            if (RETURN_TO && invocation.promptReturnTo(String(RETURN_TO))) return finish();
            project(() => invocation.applySelection('prompt', source, rest));
            continue;
          }
          if (action === 'reference') {
            const source = reply.source ?? '';
            const target = project(() => invocation.selection('reference', source));
            const referenceId = target.referenceId;
            if (!referenceId) throw new StorageError('参照定義がありません。', 422);
            const offers = new Map<string, AppRecord>();
            const rowKey = (key: RecordValues) => JSON.stringify(Object.entries(key).sort());
            const reference = {
              page: (query: NonNullable<ExecutionReply['query']>): AppPage => {
                const result = project(() =>
                  invocation.referencePage(
                    referenceId,
                    query.search ?? '',
                    Number(query.offset ?? 0),
                  ),
                );
                offers.clear();
                for (const candidate of result.records)
                  offers.set(rowKey(candidate.key), candidate);
                return {
                  records: result.records,
                  total: result.total,
                  offset: result.offset,
                  limit: 50,
                };
              },
              admit: (selection: NonNullable<ExecutionReply['selection']>) => {
                const candidate = offers.get(rowKey(selection.key));
                if (!candidate || candidate.revision !== selection.revision)
                  throw new StorageError('参照候補を再検索して選び直してください。', 422);
                return candidate;
              },
            };
            const selected = await wait(
              {
                kind: 'selection',
                ...target,
                message: '',
                options: [],
                fields: [],
              },
              reference,
            );
            if (selected.cancel) {
              if (selected.menu) {
                settleCall(true);
                rules.routeReturnTo('MENU');
                break;
              }
              continue;
            }
            if (!selected.selection) throw new StorageError('参照候補を選択してください。', 422);
            const candidate = reference.admit(selected.selection);
            project(() => invocation.applySelection('reference', source, candidate.values));
            continue;
          }
          if (action === 'edit' || action === 'copy') {
            await invocation.transition(action);
            continue;
          }
          if (action !== 'save' && action !== 'check' && action !== 'delete')
            throw this.#terminal(new Error('Invalid admitted XF200 record action: ' + action));
          if (rowAdmissionChild && action !== 'check')
            throw new StorageError('入力確認中は子の更新を確定できません。', 422);
          settleAttempt = this.#openCancellationScope(bound, 'record_action');
          ending = await invocation.write(action, async () => {
            const approval = await wait({
              kind: 'option',
              title: '削除の確認',
              message: 'このレコードを削除しますか？',
              options: ['削除する', '削除しない'],
              fields: [],
            });
            return !approval.cancel && approval.choice === 0;
          });
        } catch (error) {
          if (this.#failure || projection.failure || isTerminalHostError(error))
            throw this.#failure ?? projection.failure ?? error;
          if (isRuleBodyError(error)) {
            // A native fault takes the shared rollback, with the complete failed
            // phase still present. A recoverable validation veto is scope-local.
            onFault(error);
            settleRecordAction(false);
            break;
          }
          settleRecordAction(true);
          if (error instanceof NativeFunctionDispatchError) {
            message = error.message;
            continue;
          }
          if (!(error instanceof StorageError) || error.status !== 422) throw error;
          if (invocation.isClosing) break; // No AC/AU/AD tail reached.
          if (action === 'save') project(() => invocation.revealError(error.field));
          message = error.message;
          continue;
        }
        withView(() => {});
        if (invocation.isClosing) {
          // AC/AU/AD ran before native close. Do not truncate the generated
          // statement and its effects before the enclosing rollback sees them.
          const nativeTail = !!ending && !statementRejected;
          settleRecordAction(!nativeTail);
          if (nativeTail) rewind();
          break;
        }
        if (!ending) {
          settleRecordAction(true);
          checked = action === 'check';
          message = checked
            ? '入力内容を確認しました。まだ保存していません。'
            : '削除を取り消しました。';
          continue;
        }
        settleRecordAction(false);
        const after = action === 'save' ? invocation.afterInsert() : undefined;
        const successor = after?.functionId
          ? project(() => invocation.afterInsertParameters())
          : undefined;
        const result = project(() =>
          this.#prepareRetainedWriteReturn(rules, fn.id, ending.RETURN_CODE),
        );
        // No success notification, Map edit or successor before the receipt.
        // A merge conflict parks here, outside the native action's catch.
        settleCall(false);
        await this.#commit(bound, { kind: 'native-automatic', decision: 'commit' });
        withView(() => {});
        if (after?.functionId && successor) {
          let fault: string | undefined;
          try {
            const result = await child(after.functionId, successor);
            fault = result.reportFault ?? result.caughtScriptError;
            // The post-registration error acknowledgement is not a report
            // return to the caller. Do not advertise the failed helper's PDF;
            // ordinary direct/nested report returns still own their output.
            if (result.reportFaultOutputId)
              this.#discardUnreceiptedReports((id) => id === result.reportFaultOutputId);
          } catch (error) {
            if (!(error instanceof NativeFunctionDispatchError)) throw error;
            fault = error.message;
          }
          if (fault) {
            // Only the current epoch is rewound: the INSERT and any explicit
            // report checkpoint have already settled independently.
            this.#rewind(bound);
            const message = '登録は完了しました。登録後の処理で問題が発生しました: ' + fault;
            append(this.#logs, message);
            await wait({
              kind: 'option',
              title: '登録後の処理',
              message,
              options: ['閉じる'],
              fields: [],
            });
          }
        } else if (after?.continueAdd) {
          const choice = await wait({
            kind: 'option',
            title: '続けて登録',
            message: '登録しました。続けて入力しますか？',
            options: ['終了する', '続けて登録'],
            fields: [],
          });
          if (!choice.cancel && choice.choice === 1) {
            message = invocation.continueAdding();
            checked = true;
            continue;
          }
        }
        return result;
      }
      settleCall(true);
      return finish();
    } finally {
      try {
        projection.close();
      } finally {
        record?.close();
      }
    }
  }

  async #report(
    frame: BorrowedFrame,
    fn: ModelFunction,
    parameters: ScriptParameters,
    transfer?: MapTransfer,
  ): Promise<BorrowedReturn> {
    const { coordinator, document, classifyOperator } = this.#options;
    const db = this.#manual(frame, (view) => view);
    const bound = Object.freeze({ ...frame, checkView: db, statements: { turn: undefined } });
    const withView = <T>(read: (view: DatabaseSync) => T) => {
      try {
        this.#authorize('dispatch', fn.id);
        return this.#manual(bound, (view) => {
          authorizeConnection(view);
          return read(view);
        });
      } catch (error) {
        if (error instanceof ReportStatementReadError && !isTerminalHostError(error)) throw error;
        throw this.#terminal(error);
      }
    };
    withView(assertTransactionCheckpointAllowed);
    const append = (sink: string[], message: string) => {
      if (message) sink.push(boundedConsoleText(message).text);
      if (sink.length > 200) sink.shift();
    };
    const close = new OwnerClose(
      fn.type,
      (signal) => {
        if (signal.origin === 'operator-constructor') append(this.#diagnostics, signal.diagnostic);
        if ('error' in signal) append(this.#diagnostics, signal.error.message);
        this.#rewind(bound);
      },
      { coordinator, owner: frame.owner },
    );
    const settleReport = this.#openCancellationScope(bound, 'report');
    let keepReport = false;
    const projection = new RegisteredOfferProjection(coordinator, frame.owner, document);
    let dispatchError: NativeFunctionDispatchError | undefined;
    let reportFault: string | undefined;
    let reportFaultPath: BorrowedReturn['reportFaultPath'];
    let reportContinuationFault = false;
    const rules = new RuleExecution(
      db,
      document,
      fn.id,
      parameters,
      transfer,
      undefined,
      { main: close },
      projection,
      undefined,
      undefined,
      {
        withView,
        classify: (view, request) => classifyOperator(view, document, request),
        independent: this.#independentFor(frame),
        takeDispatchError: () => {
          const error = dispatchError;
          dispatchError = undefined;
          return error;
        },
      },
    );
    try {
      const snapshot = (output?: { name: string; id: string }): BorrowedReturn => {
        withView(() => {});
        const maps = rules.finalizeBorrowedReportReturn(output);
        const returnMap = validateReturnMap(readCallWireParameters(maps.returnMap), fn.id);
        return {
          ...maps,
          returnMap,
          reportFault,
          reportFaultOutputId: reportFault ? output?.id : undefined,
          reportFaultPath,
          normalErrorReturn: returnMap.RETURN_CODE === '99',
        };
      };
      const signal = (error: Error, helper: boolean) => {
        reportFault ??= boundedConsoleText(error.message).text;
        reportFaultPath = helper ? 'helper' : 'execute';
        if (error instanceof RuleScriptError && error.resumedRule) {
          // XF290:138–159,665–713; XF390:179–199,1051–1056,1183–1219.
          // A helper can finish a report with Map99 after its calling rule
          // handled a child report return. End collection, not PDF assembly.
          // A standalone resumed fault has no caller to handle that return.
          if (!helper) reportFaultPath = 'resumed-execute';
          else if (!error.reportHelperReturns.length)
            reportFaultPath = 'resumed-helper-without-return';
          reportContinuationFault = true;
          append(this.#logs, reportFault);
          append(this.#diagnostics, boundedConsoleText(error.message).text);
          // This helper finishes its native return after the caught exception.
          // Preserve only PDFs actually returned to this report's current rule;
          // the SQL tail and unrelated pending artifacts still rewind.
          if (!this.#evaluatorChildDepth)
            this.#rewind(bound, helper ? error.reportHelperReturns : []);
          rules.mergeReturnMap({ RETURN_CODE: '99' });
          return;
        }
        if (helper) this.#rewind(bound);
        else if (this.#options.dialog) {
          // Execute-level native catches show a diagnostic outside the return
          // Map. Deliver the actual error once on the caller's next dialog.
          const diagnostic = boundedConsoleText(error.message).text;
          append(this.#logs, diagnostic);
          this.#reportDialogDiagnostics.add(diagnostic);
        }
        rules.signalOwnerClose(close, { origin: 'native-catch', error });
      };
      let cancelled = false;
      this.#bindRuleTableCopy(rules, bound, snapshot);
      await rules.enableAsync(async ({ action, args }) => {
        const admittedBefore = this.#dialogAdmissions;
        try {
          withView(() => {});
          switch (action) {
            case 'call':
            case 'sessionCall':
              const missing = this.#sessionLookupFailure(action, args);
              if (missing) return missing;
              const insideWrite = rules.hasActiveEvaluatorWrite;
              if (insideWrite) this.#evaluatorChildDepth++;
              try {
                const child = await this.#invoke(
                  String(args[0]),
                  () => readCallWireParameters(args[1]),
                  bound,
                  args[2] as MapTransfer,
                );
                // Like XF000:481–496, returning Map99 to the running caller is
                // distinct from the call throwing. Only this rule turn can use
                // the returned helper fault as part of its own native catch.
                if (
                  child.normalErrorReturn &&
                  (child.reportFaultPath === 'helper' ||
                    child.reportFaultPath === 'resumed-helper-without-return')
                )
                  rules.noteReportHelperReturn(child.reportFaultOutputId);
                return child;
              } catch (error) {
                if (!(error instanceof NativeFunctionDispatchError) || action !== 'call')
                  throw error;
                dispatchError = error;
                return null;
              } finally {
                if (insideWrite) this.#evaluatorChildDepth--;
              }
            case 'commit':
              snapshot();
              await this.#commit(bound);
              return null;
            case 'rollback':
              this.#rewind(bound);
              return null;
            case 'dialog':
              return await this.#scriptDialog(bound, args[0]);
            case 'checklist':
            case 'workspaceFile':
              return await this.#auxiliaryDialog(bound, action, args);
            case 'cancel':
              cancelled = true;
              append(this.#logs, String(args[0] ?? ''));
              return null;
            case 'log':
            case 'status':
              append(this.#logs, String(args[0] ?? ''));
              return null;
            default:
              throw invalidBorrowedControl('report', action);
          }
        } catch (error) {
          if (error instanceof NativeFunctionDispatchError) throw error;
          throw this.#terminal(error);
        } finally {
          if (admittedBefore !== this.#dialogAdmissions) rules.noteRetainedRuleResume();
        }
      });
      rules.onGeneratedReadFailure = (message) => append(this.#logs, message);
      let headerDetail: ReturnType<typeof headerDetailReportDefinition> | undefined;
      let definition: ReturnType<typeof reportDefinition>;
      try {
        headerDetail = fn.type === 'XF390' ? headerDetailReportDefinition(document, fn) : undefined;
        definition = headerDetail?.definition ?? reportDefinition(document, fn);
      } catch (error) {
        if (isTerminalHostError(error)) throw error;
        // Definition/render-plan errors can precede the first generated read.
        // Initialize the registered Map before signalling its owner close.
        snapshot();
        signal(error instanceof Error ? error : new Error(String(error)), false);
        return snapshot();
      }
      const scope: RecordValues = {};
      const record = await readReportRecord(
        db,
        rules,
        document,
        fn,
        definition,
        parameters,
        scope,
        (_stage, error) => signal(error, true),
      );
      if (!record) rules.mergeReturnMap({ RETURN_CODE: '01' });
      if (cancelled || !record) {
        const maps = snapshot();
        if (!maps.normalErrorReturn && !this.#evaluatorChildDepth)
          await this.#commit(bound, { kind: 'native-automatic', decision: 'commit' });
        keepReport = true;
        return maps;
      }
      const id = randomUUID(),
        name = 'report-' + id + '.pdf';
      const hadFilenameAtFault = fn.type === 'XF390' && !reportContinuationFault;
      rules.setReportFileName(name);
      const colors = () => {
        const states = rules.states(scope);
        return Object.fromEntries(
          Object.keys(scope).map((source) => [
            source,
            states[source.replace('.', '_')]?.color ?? 'black',
          ]),
        );
      };
      const values = rules.reportValues(scope);
      const adapters = defaultReportAdapters;
      const text = reportTextResolver(db, document, fn, values, colors(), adapters.format);
      const detailValues = { ...values };
      const tables: ReportBodyBlock[] = [];
      const warnings: string[] = [];
      let bytes: Uint8Array;
      try {
        for (const block of headerDetail?.blocks ?? []) {
          // Never open another report prompt after the retained failure. Render
          // the collected blocks and the failed block's caption, then resume
          // the caller with the native filename and the registered PDF.
          if (reportContinuationFault) break;
          const caption = headerDetailReportCaption(block);
          const result = await readBorrowedReportBlock(
            [db, rules, document, fn, block, detailValues],
            (error) => signal(error, true),
          );
          withView(() => {});
          // Read the actual header cells even when the block exited mid-rule.
          Object.assign(detailValues, rules.reportValues(scope));
          if (result.kind === 'caught') {
            if (caption) tables.push({ captionOnly: caption });
          } else
            tables.push(
              headerDetailReportTable(
                db,
                document,
                fn,
                definition,
                block,
                result.records,
                adapters.format,
              ),
            );
        }
        const footer = reportTextResolver(
          db,
          document,
          fn,
          detailValues,
          colors(),
          adapters.format,
        );
        bytes = await renderReportPdf({
          document,
          fn,
          definition,
          assets: readAssets(db).assets,
          values,
          text,
          externalValue: text.externalValue,
          graphics: adapters.graphics,
          tables,
          footer: { text: footer, values: detailValues, externalValue: footer.externalValue },
          warning: (message) => {
            append(warnings, message);
            append(this.#logs, message);
          },
        });
      } catch (error) {
        if (
          this.#failure ||
          projection.failure ||
          isTerminalHostError(error) ||
          error instanceof RuleVMError ||
          (error instanceof StorageError && !(error instanceof RuleScriptError))
        )
          throw this.#failure ?? projection.failure ?? error;
        // Execute's fatal render catch is separate from the two reader helpers.
        signal(error instanceof Error ? error : new Error(String(error)), false);
        return snapshot();
      }
      withView(() => {});
      if (
        this.#reportOutputs.size >= 20 ||
        [...this.#reportOutputs.values()].reduce(
          (total, { output }) => total + output.bytes.length,
          bytes.length,
        ) >
          32 * 1024 * 1024
      )
        throw webLimitRefusal('一連のPDF出力の上限(20件/32MB)を超えています。');
      if (fn.type === 'XF290') rules.setReportFileName(name);
      if (this.#evaluatorReportPreviewDepth) {
        const maps = snapshot();
        keepReport = true; // The enclosing Evaluator owns the discard scope.
        return maps;
      }
      const maps = snapshot({ name, id });
      const output: ReportOutput = {
        id,
        name,
        bytes,
        mime: 'application/pdf',
        reportFunction: { id: fn.id, name: fn.name },
        ...(warnings.length ? { warnings } : {}),
      };
      if (!maps.normalErrorReturn) {
        // The rendered bytes are fixed before merge and not a guest value. A
        // conflicted checkpoint keeps the same name/bytes and staged ID.
        const staged = coordinator.stage(frame.owner, {
          outputId: id,
          discard: () => this.#reportOutputs.delete(id),
        });
        if (staged.kind !== 'staged') throw this.#outcomeError('report output stage', staged);
        try {
          await this.#commit(bound, { kind: 'native-automatic', decision: 'commit' });
        } finally {
          // An acknowledged merge remains durable even if rebase failed.
          if (this.#receipts.some((receipt) => receipt.outputIds.includes(id)))
            this.#reportOutputs.set(id, { output, settlement: 'checkpoint' });
        }
      } else {
        this.#reportOutputs.set(id, {
          output,
          settlement: close.lastSignal || reportFault ? 'return-only' : 'checkpoint',
          hadFilenameAtFault: reportContinuationFault ? hadFilenameAtFault : undefined,
        });
      }
      // Native close skips settlement for Map99. Only an actual helper
      // rewind, cancelled continuation, or trial discard ends pending work.
      keepReport = true;
      return maps;
    } finally {
      try {
        projection.close();
      } finally {
        try {
          rules.close();
        } finally {
          settleReport(!keepReport);
        }
      }
    }
  }

  async #header(
    frame: BorrowedFrame,
    fn: ModelFunction,
    parameters: ScriptParameters,
    transfer: MapTransfer | undefined,
    present: NonNullable<BorrowedXf000Options['header']>,
  ): Promise<BorrowedReturn> {
    const { coordinator, document, classifyOperator } = this.#options;
    const db = this.#manual(frame, (view) => view);
    const bound = Object.freeze({ ...frame, checkView: db, statements: { turn: undefined } });
    const withView = <T>(read: (view: DatabaseSync) => T, generated = false) => {
      if (this.#failure) throw this.#failure;
      const guard = generated && this.#options.generatedListReadGuard;
      if (!guard) this.#authorize('dispatch', fn.id);
      return this.#manual(bound, (view) => {
        try {
          if (guard) authorizeGeneratedRead(guard);
          if (generated) authorizeGeneratedConnectionRead(view);
          else authorizeConnection(view);
        } catch (error) {
          throw this.#terminal(error);
        }
        return read(view);
      });
    };
    withView((view) => this.#assertCommitView(view));
    let closeSignals = 0;
    let initialNullSignal: number | undefined;
    let dispatchError: NativeFunctionDispatchError | undefined;
    const append = (sink: string[], message: string) => {
      if (message) sink.push(boundedConsoleText(message).text);
      if (sink.length > 200) sink.shift();
    };
    const close = new OwnerClose(
      'XF300',
      (signal) => {
        if (signal.origin === 'operator-constructor') append(this.#diagnostics, signal.diagnostic);
        if (signal.origin === 'native-catch') append(this.#diagnostics, signal.error.message);
        // XF300:1147–1182 hides and rewinds but leaves isClosing unchanged.
        this.#rewind(bound);
        closeSignals++;
        this.#observeNativeClose(fn.id, '99');
      },
      { coordinator, owner: frame.owner },
    );
    const projection = new RegisteredOfferProjection(coordinator, frame.owner, document);
    let header: HeaderInvocation | undefined;
    const wait = async (
      dialog: Exclude<ScriptDialog, { kind: 'unloaded-after-catch' }> | UnloadedHeaderDialog,
      keys?: ModelField[],
    ) => {
      withView(() => {});
      const stepId = randomUUID();
      const waiting = coordinator.wait(frame.owner, { stepId });
      if (waiting.kind !== 'waiting') throw this.#outcomeError('header wait', waiting);
      // Retiring the read/display wait is not a second XF300 rewind. In
      // particular, the initial-null helper has already rewound before BR.
      if (frame.rootCancellationScope && dialog.kind !== 'input')
        this.#parkedHeaderReads.add(frame.owner);
      const step = { stepId, epoch: waiting.retained.epoch };
      let reply: Awaited<ReturnType<typeof present>>;
      const tree =
        dialog.kind === 'header' || dialog.kind === 'unloaded-after-catch'
          ? header?.treeOffers()
          : undefined;
      const validate = (input: Awaited<ReturnType<typeof present>>) => {
        if (input.stepId !== stepId) throw new StorageError('Stale XF300 header step.', 409);
        if (input.treeNode !== undefined && !tree?.some(({ id }) => id === input.treeNode))
          throw new StorageError('Stale XF300 tree node.', 409);
        if (isHeaderTreeAction(input.action)) {
          if (dialog.kind !== 'header' && dialog.kind !== 'unloaded-after-catch')
            throw new StorageError('この画面では構成ツリーを操作できません。', 422);
          header!.validateTreeAction(input.action, input.source);
        }
        if (input.action === 'headerQuery' && input.query)
          header!.validateOfferedQuery(input.query);
        if (input.action === 'headerCheck') {
          if (dialog.kind !== 'header' || !input.selection)
            throw new StorageError('選択行を確認してください。', 422);
          const selected = input.selection;
          if (
            !dialog.page?.records.some(
              ({ key, revision }) =>
                revision === selected.revision && isDeepStrictEqual(key, selected.key),
            )
          )
            throw new StorageError('提示された行を選び直してください。', 409);
        }
        if (dialog.kind === 'headerRead') return validateHeaderReadReply(dialog, input);
        if (!keys || dialog.kind !== 'input' || input.cancel) return input;
        if (
          Object.keys(input.values).some((key) => !dialog.fields.some((field) => field.key === key))
        )
          throw new StorageError('提示されていないキー項目です。', 422);
        return {
          ...input,
          values: Object.fromEntries(
            dialog.fields.map((field) => [
              field.key,
              validateHeaderKeyDialogValue(
                field,
                Object.hasOwn(input.values, field.key) ? input.values[field.key] : field.value,
                keys.find((item) => item.id === field.key),
              ),
            ]),
          ),
        };
      };
      let admitted = false;
      const resume = () => coordinator.resume(frame.owner, step);
      try {
        reply = await present({
          stepId,
          admit: (input) => {
            this.#options.authorize('dispatch', fn.id);
            const normalized = validate(input);
            const result = resume();
            if (result.kind === 'refused')
              throw new StorageError('この入力要求は終了しています。', 409);
            admitted = true;
            if (result.kind !== 'resumed') throw this.#outcomeError('header resume', result);
            return normalized;
          },
          dialog: structuredClone(dialog),
          ...(tree?.length ? { tree } : {}),
        });
        if (!admitted) {
          // Private presenters predate host reply admission (and may supply tree/menu).
          this.#authorize('dispatch', fn.id);
          reply = validate(reply);
          const result = resume();
          if (result.kind !== 'resumed') throw this.#outcomeError('header resume', result);
        }
      } catch (cause) {
        if (cause === retireBorrowedWait) throw cause;
        const error = this.#terminal(cause);
        if (!admitted) {
          const resumed = resume();
          if (resumed.kind === 'resumed') this.#failFrame(frame, error);
          else if (resumed.kind === 'terminal') this.#outcomeError('header wait failure', resumed);
        }
        throw error;
      }
      this.#parkedHeaderReads.delete(frame.owner);
      withView(() => {});
      return reply;
    };
    try {
      const invocation = (header = new HeaderInvocation(
        db,
        fn.id,
        parameters,
        transfer,
        (offer) => wait(offer),
        (offer, keys) => wait(offer, keys),
        {
          rules: () =>
            new RuleExecution(
              db,
              document,
              fn.id,
              parameters,
              transfer,
              undefined,
              { main: close },
              projection,
              undefined,
              undefined,
              {
                withView,
                withGeneratedReadView: (read) => withView(read, true),
                classify: (view, request) => classifyOperator(view, document, request),
                independent: this.#independentFor(frame),
                takeDispatchError: () => {
                  const error = dispatchError;
                  dispatchError = undefined;
                  return error;
                },
              },
            ),
          // Never yield with a legacy file-backed transaction or during a private fixture.
          resumeScan: this.#options.workspace
            ? () =>
                this.#resumeCooperativeWork(frame, () =>
                  withView((view) => this.#assertCommitView(view)),
                )
            : undefined,
          onFault: (error) => {
            this.#rewind(bound); // XF300:1192–1205 helper, then the setter's rewind
            header!.rules.signalOwnerClose(close, { origin: 'native-catch', error });
            if (error instanceof NullHeaderKey && !header!.hasHeader)
              initialNullSignal ??= closeSignals;
          },
        },
      ));
      const { rules } = invocation;
      rules.onGeneratedReadFailure = (message) => append(this.#logs, message);
      const snapshot = (closing = true): BorrowedReturn => {
        withView(() => {});
        const maps = rules.snapshotMaps(true);
        const decoded = readCallWireParameters(maps.returnMap);
        const returnMap = closing ? validateReturnMap(decoded, fn.id) : decoded;
        return { ...maps, returnMap, normalErrorReturn: returnMap.RETURN_CODE === '99' };
      };
      const finish = async (exit = false) => {
        if (exit) rules.mergeReturnMap({ RETURN_TO: '' });
        const maps = snapshot();
        if (!maps.normalErrorReturn)
          await this.#commit(bound, { kind: 'native-automatic', decision: 'commit' });
        return maps;
      };
      // Do not inherit the CHECK-only child restriction from the fixed-view guard.
      const child = (id: string, input: ScriptParameters, graph?: MapTransfer) =>
        this.#invoke(id, () => input, frame, graph);
      this.#bindRuleTableCopy(rules, bound, snapshot);
      await rules.enableAsync(async ({ action, args }) => {
        try {
          withView(() => {});
          switch (action) {
            case 'call':
            case 'sessionCall':
              try {
                return (
                  this.#sessionLookupFailure(action, args) ??
                  (await child(
                    String(args[0]),
                    readCallWireParameters(args[1]),
                    args[2] as MapTransfer,
                  ))
                );
              } catch (error) {
                if (action !== 'call' || !(error instanceof NativeFunctionDispatchError))
                  throw error;
                dispatchError = error; // apply the setter on the resumed guest stack
                return null;
              }
            case 'commit':
              snapshot();
              await this.#commit(bound);
              return null;
            case 'rollback':
              this.#rewind(bound);
              return null;
            case 'cancel':
              invocation.requestClose();
              if (args[0]) append(this.#logs, String(args[0]));
              return null;
            case 'log':
            case 'status':
              append(this.#logs, String(args[0] ?? ''));
              return null;
            case 'dialog':
              return await this.#scriptDialog(bound, args[0]);
            case 'checklist':
            case 'workspaceFile':
              return await this.#auxiliaryDialog(bound, action, args);
            default:
              throw invalidBorrowedControl('XF300', action);
          }
        } catch (error) {
          if (error instanceof NativeFunctionDispatchError) throw error;
          throw this.#terminal(error);
        }
      });
      let message = await invocation.open();
      // The U2 helper hides before first show, not after it. A second close
      // reached by the initial tail or any later hide must not publish an offer.
      let lastShownSignals: number | undefined;
      for (;;) {
        if (invocation.closedByKeyInput) return await finish();
        if (invocation.skipInitialDisplay) return snapshot();
        const maps = snapshot(closeSignals > 0);
        if (
          lastShownSignals !== undefined
            ? lastShownSignals !== closeSignals
            : invocation.unloadedAfterCatch
              ? initialNullSignal !== closeSignals
              : !invocation.hasHeader || (closeSignals > 0 && maps.normalErrorReturn)
        )
          return maps;
        lastShownSignals = closeSignals;
        const reply = await wait(
          invocation.unloadedAfterCatch
            ? invocation.unloadedDialog(message)
            : invocation.dialog(message),
        );
        if (reply.cancel) return await finish(true);
        if (reply.menu) {
          rules.routeReturnTo('MENU');
          return await finish();
        }
        if (reply.treeNode !== undefined) {
          message = await invocation.selectTreeNode(reply.treeNode);
        } else if (isHeaderTreeAction(reply.action)) {
          message = await invocation.treeAction(reply.action, reply.source!);
        } else if (reply.action === 'headerTab') {
          await invocation.selectTab(reply.source!);
          message = '';
        } else if (reply.action === 'headerQuery') {
          await invocation.query(reply.query!);
          message = '';
        } else if (invocation.unloadedAfterCatch && (reply.selection || reply.selections)) {
          message = '読み込まれた見出しがありません。';
        } else if (reply.action === 'headerCheck' && reply.selection) {
          invocation.toggleCheck(reply.selection);
        } else if (reply.action === 'headerRows' && reply.selections) {
          if (invocation.rowsReturn(reply.selections)) return await finish();
          message = '選択行を返信しました。';
        } else {
          const activeGraph = rules.mapGraph();
          const button =
            reply.action === 'headerButton' ? invocation.button(reply.source!) : undefined;
          if (button?.action === 'EXIT') return await finish(true);
          if (
            invocation.unloadedAfterCatch &&
            button &&
            ['OUTPUT', 'RETURN_ROWS'].includes(button.action)
          ) {
            message = '読み込まれた見出しがありません。';
            continue;
          }
          const row =
            reply.action === 'headerRow' && reply.selection
              ? invocation.rowAction(reply.selection)
              : undefined;
          if (row && !row.call) return await finish();
          const linked =
            reply.action === 'headerLink' && reply.selection
              ? invocation.linkedAction(reply.source!, reply.selection)
              : undefined;
          const prompt =
            reply.action === 'headerPrompt'
              ? invocation.filterPrompt(reply.source!, reply.values)
              : undefined;
          const target = row?.call ?? linked ?? prompt ?? (button && invocation.target(button.id));
          if (!target) throw new StorageError('Invalid XF300 header reply.', 422);
          if (prompt) invocation.retainFilterInput(prompt);
          const shared = button?.action === 'ADD';
          const settlePrompt = prompt && this.#openCancellationScope(bound, 'header_prompt');
          let returned: BorrowedReturn;
          let shouldClose: boolean;
          try {
            returned = await child(target.functionId, target.parameters, {
              ...activeGraph,
              parametersMapId: shared ? activeGraph.parametersMapId : undefined,
            });
            if (prompt) this.#assertPromptReturned(returned);
            if (shared && returned.graph.parametersMapId === activeGraph.parametersMapId)
              rules.reconcileChildParameters(returned.parameters, returned.graph, activeGraph);
            else rules.applyGraph(returned.graph);
            shouldClose = row
              ? await invocation.afterRowChild(returned.returnMap, returned.graph)
              : linked
                ? invocation.afterLinkedChild(returned.returnMap)
                : prompt
                  ? invocation.applyFilterPrompt(prompt, returned.returnMap)
                  : await invocation.afterChild(button!.action, returned.returnMap);
          } catch (error) {
            if (!settlePrompt || this.#failure || isTerminalHostError(error)) throw error;
            settlePrompt(true);
            message =
              '候補の呼出を終了しました: ' +
              (error instanceof Error ? error.message : String(error));
            continue;
          }
          settlePrompt?.(false);
          if (shouldClose) return await finish();
          if (closeSignals !== lastShownSignals) return snapshot();
          if (!linked) message = listChildMessage(returned.returnMap);
        }
      }
    } finally {
      try {
        projection.close();
      } finally {
        header?.close();
      }
    }
  }

  async #selection(
    frame: BorrowedFrame,
    fn: ModelFunction,
    parameters: ScriptParameters,
    transfer: MapTransfer | undefined,
    present: NonNullable<BorrowedXf000Options['selection']>,
  ): Promise<BorrowedReturn> {
    const { coordinator, document, classifyOperator } = this.#options;
    const ownerKind = fn.type === 'XF100' ? 'XF100' : 'XF110';
    const xf100 = ownerKind === 'XF100';
    const registration = this.#options.batch;
    const batch = !xf100 && registration?.supports?.(fn) !== false ? registration : undefined;
    let batchView: DatabaseSync | undefined;
    const withView = <T>(read: (db: DatabaseSync) => T, generated = false) => {
      if (this.#failure) throw this.#failure;
      const readGuard = generated && this.#options.generatedListReadGuard;
      if (!readGuard) this.#authorize('dispatch', frame.functionId);
      if (!coordinator.activeEpoch(frame.owner))
        throw this.#terminal(new Error('Borrowed list has no active use-right.'));
      return coordinator.manual(frame.owner, (db) => {
        try {
          this.#assertWorkspaceView(db);
          if (readGuard) authorizeGeneratedRead(readGuard);
          if (generated) authorizeGeneratedConnectionRead(db);
          else authorizeConnection(db);
          if (
            !db.isOpen ||
            !db.isTransaction ||
            isOfferProjection(db) ||
            TableEvaluators.inOperation(db) ||
            isTransactionCheckpointProhibited(db)
          )
            throw new Error('Borrowed list lost its transaction view or entered a legacy scope.');
          if (batchView && db !== batchView)
            throw new OwnerTurnInvariantError('turn', 'Owner close: changed SubList view.');
          if (operatorStatementTurn(db))
            throw new OwnerTurnInvariantError('turn', 'Owner close: mixed list statement policy.');
        } catch (error) {
          throw this.#terminal(error);
        }
        return read(db);
      });
    };
    let shown = false;
    let hidden = false;
    let isClosing = false;
    let dispatchError: NativeFunctionDispatchError | undefined;
    const append = (sink: string[], message: string) => {
      if (message) sink.push(boundedConsoleText(message).text);
      if (sink.length > 200) sink.shift();
    };
    const diagnose = (message: string) => append(this.#diagnostics, message);
    const receiver = new OwnerClose(
      ownerKind,
      (signal) => {
        if (signal.origin === 'operator-constructor') diagnose(signal.diagnostic);
        if (signal.origin === 'native-catch') diagnose(signal.error.message);
        // OwnerClose has already written Map99. XF100's setter rewinds now;
        // XF110's only hides, even if its Map subsequently becomes child00.
        if (xf100) {
          this.#rewind(frame);
          isClosing = true;
        }
        hidden = true;
        // This is the actual main-list close/hide, after the bridge wrote 99.
        // XF110 may subsequently adopt a child's 00 before first display.
        this.#observeNativeClose(fn.id, '99');
      },
      { coordinator, owner: frame.owner },
    );
    let sublistError = false;
    let sublistCancelled = false;
    const sublist =
      batch &&
      new OwnerClose(
        'XF110_SubList',
        (signal) => {
          sublistError = true;
          if (signal.origin === 'native-catch') diagnose(signal.error.message);
        },
        { coordinator, owner: frame.owner },
      );
    if (batch) batchView = withView((db) => db);
    const projection = new RegisteredOfferProjection(coordinator, frame.owner, document);
    const rules = new RuleExecution(
      batchView,
      document,
      fn.id,
      parameters,
      transfer,
      xf100 ? undefined : { put: { RETURN_CODE: '21' }, remove: [] },
      { main: receiver, sublist },
      projection,
      {
        withView,
        withGeneratedReadView: (read) => withView(read, true),
        ...(batch ? { sublist: true } : {}),
        classify: (db, request) => classifyOperator(db, document, request),
        sessionNumbers: this.#options.sessionNumbers,
        independent: this.#independentFor(frame),
        takeDispatchError: () => {
          const error = dispatchError;
          dispatchError = undefined;
          return error;
        },
      },
    );
    const childTransfer = () => ({ ...rules.mapGraph(), parametersMapId: undefined });
    rules.onGeneratedReadFailure = (message) => append(this.#logs, message);
    const snapshot = (closing = true): BorrowedReturn => {
      const maps = rules.snapshotMaps(true);
      const decoded = readCallWireParameters(maps.returnMap);
      const returnMap = closing ? validateReturnMap(decoded, fn.id) : decoded;
      return {
        parameters: readCallWireParameters(maps.parameters),
        returnMap,
        graph: maps.graph,
        caughtScriptError,
        normalErrorReturn: returnMap.RETURN_CODE === '99',
      };
    };
    const cursor: BorrowedListCursor = {
      image: new ListReadSnapshot(),
      // D13 public lists freeze ordered keys, not the payload: an AR rule can
      // delete an upcoming row on this same borrow. Private native Relation
      // fixtures still retain their frozen payload across explicit rewinds.
      liveKeys: this.#options.workspace,
    };
    const clearCursor = () => {
      cursor.image.clear();
      cursor.fields = undefined;
    };
    const rowKey = (key: RecordValues) => JSON.stringify(Object.entries(key).sort());
    const offers = new Map<string, AppRecord>();
    type Page = ReturnType<typeof applicationList>;
    let page: Page | undefined;
    let lastQuery: SelectionQuery | undefined;
    let filterDraft: RecordValues | undefined;
    const searchOperations = new Set<string>();
    let deferredInitialQuery = false;
    let suppressAutoOnNextQuery = false;
    let nextOffset = 0;
    let displayOffset = 0;
    let diagnostic: string | undefined;
    let message: string | undefined;
    let initialReadFault = false;
    let caughtScriptError: string | undefined;
    let scopedReadRefusal: string | undefined;
    const pagedRead = Number(fn.attributes.InitialReadCount ?? 0) === 0;
    const mode = xf100 ? xf100SelectionMode(fn) : 'none';
    const clearOffers = () => {
      offers.clear();
      clearCursor();
      rules.releasePrivateListColumns();
    };
    const canPresent = (maps: BorrowedReturn) =>
      shown ? !hidden : !isClosing && (xf100 || maps.returnMap.RETURN_CODE !== '99');
    const close = async (selection?: AppRecord) => {
      if (selection) {
        const table = document.tables.find((table) => table.id === fn.table)!;
        const edits = selectionReturn(fn, table, selection, {}, document);
        rules.mergeReturnMap(edits);
        const refs = rules.nativeColumnObjects(selection.values);
        const returned = Object.fromEntries(
          Object.entries(refs).filter(([key]) => Object.hasOwn(edits, key)),
        );
        if (fn.attributes.ParmType === 'COLUMNS' && Object.keys(returned).length)
          rules.mergeReturnMap(
            Object.fromEntries(Object.keys(returned).map((key) => [key, { $xteaByteArray: true }])),
            { t: 'props', v: returned },
          );
      }
      const maps = snapshot();
      if (!xf100 && typeof maps.returnMap.RETURN_CODE === 'string')
        this.#observeNativeClose(fn.id, maps.returnMap.RETURN_CODE);
      if (xf100 && !hidden && !isClosing && maps.returnMap.RETURN_CODE !== '99')
        await this.#commit(frame, { kind: 'native-automatic', decision: 'commit' });
      return maps;
    };
    try {
      this.#bindRuleTableCopy(rules, frame, snapshot);
      await rules.enableAsync(async ({ action, args }) => {
        this.#authorize('dispatch', fn.id);
        if (!Array.isArray(args))
          throw this.#terminal(new Error('Invalid borrowed list control arguments.'));
        switch (action) {
          case 'call':
          case 'sessionCall': {
            const missing = this.#sessionLookupFailure(action, args);
            if (missing) return missing;
            const atomic = rules.hasActiveEvaluatorWrite;
            if (atomic) this.#evaluatorChildDepth++;
            try {
              return await this.#invoke(
                String(args[0]),
                () => readCallWireParameters(args[1]),
                frame,
                args[2] as MapTransfer,
              );
            } catch (error) {
              if (action !== 'call' || !(error instanceof NativeFunctionDispatchError)) throw error;
              // Signal on the resumed VM stack, not inside its Asyncify host call.
              dispatchError = error;
              return null;
            } finally {
              if (atomic) this.#evaluatorChildDepth--;
            }
          }
          case 'commit':
            // Fallible Map/graph and policy preflight before any settlement.
            try {
              snapshot();
              withView(assertTransactionCheckpointAllowed);
              await this.#commit(frame);
            } catch (error) {
              throw this.#terminal(error);
            }
            return null;
          case 'rollback':
            withView(assertTransactionCheckpointAllowed);
            this.#rewind(frame);
            return null;
          case 'dialog':
            return await this.#scriptDialog(
              frame,
              args[0],
              rules.hasActiveEvaluatorWrite ? { checking: false } : undefined,
            );
          case 'checklist':
          case 'workspaceFile':
            return await this.#auxiliaryDialog(frame, action, args);
          case 'cancel':
            if (rules.inBatchEditing) {
              if (!batch?.presentMain)
                throw this.#terminal(
                  new Error('SubList cancellation has no retained main presenter.'),
                );
              sublistCancelled = true; // Not SubList ERROR; preserve the live main Map.
            } else if (!xf100) isClosing = true; // XF110 cancel is not the setter/hide.
            if (args[0]) {
              if (batch?.presentMain) append(this.#logs, String(args[0]));
              else diagnose(String(args[0]));
            }
            return null;
          case 'status':
          case 'log':
            append(this.#logs, String(args[0] ?? ''));
            return null;
          default:
            throw invalidBorrowedControl('list', action);
        }
      });
      const filters = Object.fromEntries(
        fn.filters.flatMap(({ source }) => {
          if (!Object.hasOwn(parameters, source)) return [];
          const value = parameters[source];
          if (
            value == null ||
            isLongTransfer(value) ||
            ['string', 'number', 'boolean'].includes(typeof value)
          )
            return [
              [
                source,
                value == null ? null : isLongTransfer(value) ? value.$xteaLong : String(value),
              ],
            ];
          throw new StorageError('検索条件への引数が不正です: ' + source, 422);
        }),
      );
      const metadata = withView((db) =>
        applicationFilterMetadata(db, fn.id, JSON.stringify(filters)),
      );
      if (
        !xf100 &&
        fn.filters.some(
          (filter) =>
            !optionTokens(filter.options).some((token) =>
              ['HIDDEN', 'NON_EDITABLE', 'NO_EDIT'].includes(token),
            ),
        )
      ) {
        message = consumeInitialMessage({ ...parameters });
        if (message !== undefined) rules.removeMapKeys('parmMap', ['INITIAL_MESSAGE']);
      }
      const queryKey = ({
        search = '',
        sort = '',
        direction = 'asc',
        filters: queryFilters,
        reverseOrder = false,
      }: SelectionQuery) => {
        let normalizedFilters: unknown;
        try {
          normalizedFilters = { ...metadata.filterDefaults, ...JSON.parse(queryFilters || '{}') };
        } catch {
          // Let ordinary search admission diagnose malformed JSON; it cannot
          // match the last valid continuation's normalized query.
          normalizedFilters = queryFilters;
        }
        return { reverseOrder, search, sort, direction, filters: normalizedFilters };
      };
      type Offer = Pick<AppRecord, 'key' | 'revision'>;
      const checkOffers = <T>(work: (live: (row: Offer) => boolean) => T) =>
        withView((db) =>
          withApplicationRevisionReader(db, fn.id, (read) =>
            work((row) => read(row.key) === row.revision),
          ),
        );
      const liveOffer = (row: Offer) => checkOffers((live) => live(row));
      const search = async (query: SelectionQuery, replaceFilterDraft = false) => {
        const requested = query;
        if (this.#options.workspace && deferredInitialQuery) {
          deferredInitialQuery = false;
          if (lastQuery && isDeepStrictEqual(queryKey(query), queryKey(lastQuery))) return;
        }
        const readAll = query.readAll === true || query.readAll === 'true';
        if (
          pagedRead &&
          readAll &&
          query.more === undefined &&
          page?.hasMore &&
          lastQuery &&
          isDeepStrictEqual(queryKey(query), queryKey(lastQuery))
        )
          query = { ...query, more: true, offset: nextOffset };
        if (query.more !== undefined) {
          if (
            !page?.hasMore ||
            query.offset !== nextOffset ||
            !lastQuery ||
            (lastQuery.refresh !== undefined && query.refresh !== lastQuery.refresh) ||
            !isDeepStrictEqual(queryKey(query), queryKey(lastQuery))
          ) {
            diagnostic = '続きの読取位置が変わりました。再検索してください。';
            return;
          }
          if (!query.more) {
            page = { ...page, hasMore: false };
            clearCursor();
            lastQuery = requested;
            return;
          }
        } else {
          clearOffers();
          page = undefined;
          lastQuery = undefined;
          nextOffset = displayOffset = 0;
          rules.resetListReferOperators();
        }
        try {
          const read = await applicationBorrowedListAsync(
            fn.id,
            {
              ...query,
              offset: query.more ? nextOffset : 0,
              parameters: JSON.stringify(filters),
              initialFilters: metadata.filterDefaults,
              pagedRead,
            },
            rules,
            cursor,
            this.#options.workspace
              ? () => this.#resumeCooperativeWork(frame, () => withView(() => {}))
              : undefined,
          );
          if (!read.hasMore) clearCursor();
          if (
            xf100 &&
            query.refresh &&
            !query.more &&
            (query.remember === true || query.remember === 'true') &&
            document.tables.some(
              ({ id, attributes }) =>
                id === document.attributes.UserFilterValueTable && !!attributes.DB,
            )
          ) {
            // Use the same eligibility and native read-only refusal as the
            // legacy search; never route a MAIN sidecar write on this borrow.
            withView((view) =>
              saveFilterValues(
                view,
                document,
                document.tables.find(({ id }) => id === fn.table)!,
                fn,
                { ...read.filterDefaults, ...JSON.parse(query.filters ?? '{}') },
              ),
            );
          }
          // XF100 defers RETURN_CODE dereference until the actual close, not a read.
          const maps = snapshot(!xf100 || !this.#options.retainInitialSelectionFault);
          if (xf100 && (read.records.length || (query.more && page?.records.length))) {
            const initial = consumeInitialMessage(maps.parameters, false);
            if (initial !== undefined) {
              message = initial;
              rules.removeMapKeys('parmMap', ['INITIAL_MESSAGE']);
              rules.removeMapKeys('returnMap', ['INITIAL_MESSAGE']);
            }
          }
          // Keep the unfinished reader state independently of main visibility.
          nextOffset += read.readCount ?? read.records.length;
          const rows = query.more ? [...(page?.records ?? []), ...read.records] : read.records;
          const records = query.more
            ? withView((db) =>
                orderApplicationRows(
                  db,
                  fn.id,
                  {
                    ...query,
                    parameters: JSON.stringify(filters),
                    initialFilters: metadata.filterDefaults,
                  },
                  rows,
                  true,
                ),
              )
            : rows;
          page = {
            ...read,
            records,
            offset: 0,
            readCount: nextOffset,
            ...(read.pagedRead
              ? { loadedCount: records.length, total: read.hasMore ? read.total : records.length }
              : {}),
          };
          lastQuery = requested;
          if (replaceFilterDraft && requested.more === undefined) filterDraft = undefined;
        } catch (error) {
          if (error instanceof ReadOnlySubDbWrite) throw this.#terminal(error);
          if (isTerminalHostError(error)) throw error;
          if (isRuleBodyError(error) || error instanceof ListReferReadError) {
            caughtScriptError = boundedConsoleText(error.message).text;
            // Native list helpers rewind BEFORE calling the setter. XF100's
            // setter then rewinds again; XF110's setter has no checkpoint.
            withView(assertTransactionCheckpointAllowed);
            this.#rewind(frame);
            rules.signalOwnerClose(receiver, { origin: 'native-catch', error });
            if (xf100 && !shown && this.#options.retainInitialSelectionFault) {
              initialReadFault = true;
              if (error instanceof RuleFieldReadRefusal) scopedReadRefusal = error.message;
              append(this.#logs, error.message);
            }
            clearOffers();
            page = lastQuery = undefined;
          } else if (error instanceof StorageError && error.status === 422 && !hidden) {
            clearOffers();
            page = lastQuery = undefined;
            diagnostic = error.message;
          } else throw error;
        }
      };
      let deferAuto = false;
      let deliverQueryAuto = false;
      const initialListing =
        (xf100 ? xf100ListsOnOpen(fn) : batchListsOnOpen(fn)) && !metadata.diagnostic;
      if (initialListing) await search({ offset: 0 });
      if (
        this.#options.workspace &&
        initialListing &&
        xf100 &&
        mode !== 'none' &&
        fn.attributes.ProcessRowIfOnlyOne === 'T' &&
        page?.records.length === 1 &&
        !page.hasMore
      )
        deferAuto = true;
      if (this.#options.workspace && deferAuto) deferredInitialQuery = true;
      const retainedBatchMain = batch?.presentMain === true;
      const displayPages = retainedBatchMain || this.#options.workspace;
      let selected: AppRecord[] = [];
      let navigation: BatchNavigation | undefined;
      const relistAfterChild = async (child: BorrowedReturn, route: unknown) => {
        if (!['10', '20', '30'].includes(String(child.returnMap.RETURN_CODE))) return;
        selected = [];
        clearOffers();
        page = undefined;
        nextOffset = displayOffset = 0;
        lastQuery = {
          ...lastQuery,
          offset: 0,
          more: undefined,
          readAll: undefined,
          refresh: randomUUID(),
        };
        if (route != null) {
          deferAuto = true;
          await search(lastQuery);
        } else if (this.#options.workspace) {
          deferAuto = true;
          page = undefined;
          suppressAutoOnNextQuery = true;
        }
      };
      for (;;) {
        // Recheck all held keys and currently loaded offers on one admitted view.
        // Never carry a successful check across a wait, child invocation or rule.
        let autoSelection: Offer | undefined;
        // XF110:1098–1118 waits for the next block within selectRowsAndList,
        // even with Map99. Only the completed read reaches the first-show guard.
        // An already-shown list never regains first admission after being hidden.
        const firstReadMore =
          !shown &&
          !isClosing &&
          initialListing &&
          !!page?.hasMore &&
          (!displayPages || hidden || snapshot().returnMap.RETURN_CODE === '99');
        offers.clear();
        if ((batch || mode === 'multiple') && selected.length)
          selected = checkOffers((live) => selected.filter(live));
        const refreshOffers = () => {
          if (page?.records.length)
            checkOffers((live) => {
              for (const row of page!.records) if (live(row)) offers.set(rowKey(row.key), row);
            });
        };
        if (firstReadMore && mode === 'multiple' && this.#options.retainInitialSelectionFault)
          refreshOffers();
        if (!firstReadMore) {
          const maps = snapshot(!xf100 || !this.#options.retainInitialSelectionFault);
          if (!initialReadFault && !canPresent(maps)) return maps;
          refreshOffers();
          if (
            mode !== 'multiple' &&
            mode !== 'none' &&
            fn.attributes.ProcessRowIfOnlyOne === 'T' &&
            page?.records.length === 1 &&
            !page.hasMore
          ) {
            const readRow = page.records[0]!;
            // Native automatic selection consumes the row produced by this read
            // before accepting any browser input. AR may have updated its version.
            if (
              mode === 'single' &&
              !deferAuto &&
              this.#options.retainInitialSelectionFault &&
              !this.#options.workspace
            )
              return await close(readRow);
            let row = offers.get(rowKey(readRow.key));
            if (!row && this.#options.workspace) {
              const revision = withView((db) => currentApplicationRevision(db, fn.id, readRow.key));
              if (revision !== undefined) {
                row = { ...readRow, revision };
                if (revision !== readRow.revision && page)
                  page = {
                    ...page,
                    records: page.records.map((record) =>
                      rowKey(record.key) === rowKey(readRow.key) ? { ...record, revision } : record,
                    ),
                  };
              }
            }
            if (row && mode === 'single' && !deferAuto) return await close(row);
            if (row && (!deferAuto || deliverQueryAuto)) {
              offers.set(rowKey(row.key), row);
              autoSelection = { key: row.key, revision: row.revision };
              if (this.#options.workspace) deferAuto = true;
            }
          }
          if (!shown && !initialReadFault) {
            hidden = false;
            shown = true;
          }
        }
        const stepId = randomUUID();
        const wait = coordinator.wait(frame.owner, { stepId });
        if (wait.kind !== 'waiting') throw this.#outcomeError('list wait', wait);
        const queryAuto = deliverQueryAuto && autoSelection !== undefined;
        deliverQueryAuto = false;
        const waiting = { stepId, epoch: wait.retained.epoch };
        let reply: BorrowedSelectionReply;
        try {
          reply = await present(
            structuredClone({
              functionId: fn.id,
              stepId,
              phase: initialReadFault
                ? 'read-failure'
                : firstReadMore
                  ? 'initial-read-more'
                  : 'main',
              initialQueryPending: deferredInitialQuery,
              metadata,
              page:
                displayPages && page?.pagedRead
                  ? {
                      ...page,
                      offset: displayOffset,
                      records: page.records.slice(displayOffset, displayOffset + page.limit),
                    }
                  : page,
              loadedPage: displayPages && page?.pagedRead ? page : undefined,
              ...(retainedBatchMain && {
                batchMain: {
                  query: lastQuery,
                  selected: selected.map(({ key, revision }) => ({ key, revision })),
                },
              }),
              query: lastQuery,
              filterDraft,
              selected: selected.map(({ key, revision }) => ({ key, revision })),
              message,
              diagnostic,
              scopedReadRefusal,
              autoSelection,
              deliverQueryAuto: queryAuto,
              selectable:
                (!firstReadMore || mode === 'multiple') && (mode !== 'none' || batch)
                  ? [...offers.values()].map(({ key, revision }) => ({ key, revision }))
                  : [],
            }),
          );
          this.#authorize('dispatch', frame.functionId);
        } catch (cause) {
          const error = this.#terminal(cause);
          if (cause === retireBorrowedWait) throw cause;
          // Reacquire only this exact parked right for fault cleanup.
          const resumed = coordinator.resume(frame.owner, waiting);
          if (resumed.kind === 'resumed') this.#failFrame(frame, error);
          else if (resumed.kind === 'terminal') this.#outcomeError('list wait failure', resumed);
          throw error;
        }
        const resumed = coordinator.resume(frame.owner, waiting);
        if (resumed.kind !== 'resumed') throw this.#outcomeError('list resume', resumed);
        if (initialReadFault || reply.action === 'close') {
          if (reply.action === 'close' && reply.menu) rules.routeReturnTo('MENU');
          return await close();
        }
        if (reply.action === 'prompt') {
          const field = fn.filters.find((item) => item.source === reply.source)!;
          const call = promptCall(field.options)!;
          const target = recordPromptFunction(document, call);
          const current: RecordValues = {
            ...metadata.filterDefaults,
            ...JSON.parse(lastQuery?.filters ?? '{}'),
            ...(reply.values as RecordValues),
          };
          filterDraft = current;
          const sent = {
            ...promptParameters(call, (source) => {
              const index = fn.filters.findIndex((filter) => filter.source === source);
              return index < 0 ? undefined : (current[String(index)] as string | null | undefined);
            }),
            RETURN_TO: fn.id,
          };
          const settleExchange = this.#openCancellationScope(frame, 'selection_prompt');
          let exchangeSettled = false;
          const finishExchange = (discard: boolean) => {
            if (exchangeSettled) return;
            exchangeSettled = true;
            settleExchange(discard);
          };
          try {
            const child = await this.#invoke(target.id, () => sent, frame);
            this.#authorize('dispatch', fn.id);
            try {
              this.#assertPromptReturned(child);
            } catch (error) {
              if (!(error instanceof NativeFunctionDispatchError)) throw error;
              finishExchange(true);
              message = '候補の呼出を終了しました: ' + error.message;
              continue;
            }
            message = String(child.returnMap.RETURN_MESSAGE ?? '');
            const routed = xf100ReturnTo(fn.id, snapshot().returnMap, child.returnMap.RETURN_TO);
            rules.routeReturnTo(child.returnMap.RETURN_TO);
            if (routed.close) {
              finishExchange(false);
              return await close();
            }
            let mapped: RecordValues;
            try {
              mapped = promptResult(call, child.returnMap, document, target, 'non99');
            } catch (error) {
              finishExchange(true);
              filterDraft = current;
              message =
                '候補の呼出を終了しました: ' +
                (error instanceof Error ? error.message : String(error));
              append(this.#logs, message);
              continue;
            }
            finishExchange(false);
            const exchangedFilters = { ...current };
            let exchanged = false;
            for (const [index, filter] of fn.filters.entries())
              if (
                Object.hasOwn(mapped, filter.source) &&
                !optionTokens(filter.options).some((option) =>
                  ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(option),
                )
              ) {
                exchangedFilters[String(index)] = mapped[filter.source]!;
                exchanged = true;
              }
            if (exchanged) {
              filterDraft = undefined;
              selected = [];
              await search({
                ...(lastQuery ?? { offset: 0 }),
                filters: JSON.stringify(exchangedFilters),
                offset: 0,
                more: undefined,
                readAll: undefined,
                refresh: randomUUID(),
              });
            }
          } catch (error) {
            finishExchange(true);
            throw error;
          }
          continue;
        }
        if (
          (reply.action === 'button' || reply.action === 'link') &&
          fn.filters.some((_, index) => Object.hasOwn(reply.values, String(index)))
        ) {
          const filters = {
            ...metadata.filterDefaults,
            ...JSON.parse(lastQuery?.filters ?? '{}'),
          } as Record<string, string>;
          for (const index of fn.filters.keys())
            if (Object.hasOwn(reply.values, String(index)))
              filters[String(index)] = String(reply.values[String(index)] ?? '');
          lastQuery = {
            ...lastQuery,
            offset: lastQuery?.offset ?? 0,
            filters: JSON.stringify(filters),
          };
        }
        if (reply.action === 'rows' || reply.action === 'null') {
          const table = document.tables.find((table) => table.id === fn.table)!;
          if (reply.action === 'null') {
            rules.mergeReturnMap(nullSelectionReturn(document, fn, table));
            return await close();
          }
          const picked = [...offers.values()].filter((row) =>
            reply.rows.some(
              (item) =>
                row.revision === item.revision &&
                rowKey(row.key) === rowKey(item.key) &&
                liveOffer(item),
            ),
          );
          if (!picked.length || picked.length !== reply.rows.length) {
            diagnostic = '候補を再検索して行を選び直してください。';
            continue;
          }
          rules.mergeReturnMap(multipleSelectionReturn(fn, table, picked, document));
          selected = picked;
          const value = snapshot();
          const route = value.returnMap.RETURN_TO;
          rules.routeReturnTo(route);
          if (xf100ReturnTo(fn.id, value.returnMap, route).close) return await close();
          message = '選択内容を確定しました。「閉じて戻る」で元の画面へ戻ります。';
          continue;
        }
        if (reply.action === 'search') {
          const { operationId } = reply;
          if (typeof operationId !== 'string' || !operationId || operationId.length > 256)
            throw terminalHostError(new Error('Invalid borrowed list search operation ID.'));
          if (searchOperations.has(operationId)) continue; // re-deliver the current turn without requerying
          if (searchOperations.size >= 10_000)
            throw webLimitRefusal('一覧の検索操作数が上限を超えました。');
          searchOperations.add(operationId);
          diagnostic = undefined;
          deliverQueryAuto = !suppressAutoOnNextQuery && reply.deferAuto === true;
          deferAuto = suppressAutoOnNextQuery || deliverQueryAuto;
          suppressAutoOnNextQuery = false;
          const offset = reply.query.offset ?? 0;
          if (mode === 'multiple' && reply.selections)
            selected = [...offers.values()].filter(
              (row) =>
                liveOffer(row) &&
                reply.selections!.some(
                  (item) => row.revision === item.revision && rowKey(row.key) === rowKey(item.key),
                ),
            );
          if (
            batch &&
            !reply.query.more &&
            !offset &&
            (reply.query.refresh !== lastQuery?.refresh ||
              !isDeepStrictEqual(queryKey(reply.query), lastQuery && queryKey(lastQuery)))
          )
            selected = [];
          if (
            displayPages &&
            !deferredInitialQuery &&
            page?.pagedRead &&
            reply.query.more === undefined &&
            lastQuery &&
            reply.query.refresh === lastQuery.refresh &&
            isDeepStrictEqual(queryKey(reply.query), queryKey(lastQuery)) &&
            offset >= 0 &&
            offset < page.records.length
          ) {
            displayOffset = offset;
          } else {
            const previous = page;
            await search(reply.query, true);
            if (displayPages && page !== previous) {
              // A continuation's offset counts source keys, including filtered
              // and missing rows. Page navigation counts accepted rows only.
              const accepted = Math.min(
                previous?.records.length ?? 0,
                Math.max(0, (page?.records.length ?? 0) - 1),
              );
              displayOffset =
                reply.query.more && !reply.query.readAll && page
                  ? Math.floor(accepted / page.limit) * page.limit
                  : 0;
            }
          }
        } else if (
          (reply.action === 'batchPrompt' && retainedBatchMain && !firstReadMore) ||
          (reply.action === 'selectionPrompt' && xf100)
        ) {
          const field = fn.filters.find(({ source }) => source === reply.source);
          const call = field && promptCall(field.options);
          if (!field || !call)
            throw new StorageError('この項目から候補を選択できません: ' + reply.source, 422);
          const filters = {
            ...metadata.filterDefaults,
            ...JSON.parse(lastQuery?.filters ?? '{}'),
          } as Record<string, string>;
          for (const index of fn.filters.keys())
            if (Object.hasOwn(reply.values, String(index)))
              filters[String(index)] = String(reply.values[String(index)] ?? '');
          lastQuery = {
            ...lastQuery,
            offset: lastQuery?.offset ?? 0,
            filters: JSON.stringify(filters),
          };
          diagnostic = undefined;
          message = '';
          try {
            const target = recordPromptFunction(document, call);
            const sent = {
              ...promptParameters(call, (source) => {
                const index = fn.filters.findIndex((filter) => filter.source === source);
                return index < 0 ? undefined : filters[String(index)];
              }),
              RETURN_TO: fn.id,
            };
            const diagnosticsBefore = this.#diagnostics.length;
            const child = await this.#invoke(target.id, () => sent, frame, childTransfer());
            this.#assertPromptReturned(child);
            rules.applyGraph(child.graph);
            if (this.#diagnostics.length > diagnosticsBefore)
              throw new NativeFunctionDispatchError(this.#diagnostics.at(-1)!);
            const routed = xf100ReturnTo(fn.id, snapshot().returnMap, child.returnMap.RETURN_TO);
            rules.routeReturnTo(child.returnMap.RETURN_TO);
            if (routed.close) return await close();
            const mapped = promptResult(call, child.returnMap, document, target, 'non99');
            let exchanged = false;
            for (const [index, filter] of fn.filters.entries())
              if (
                Object.hasOwn(mapped, filter.source) &&
                !optionTokens(filter.options).some((token) =>
                  ['HIDDEN', 'NON_EDITABLE', 'NO_EDIT'].includes(token),
                )
              ) {
                filters[String(index)] = String(mapped[filter.source] ?? '');
                exchanged = true;
              }
            if (exchanged && reply.action === 'selectionPrompt') {
              selected = [];
              clearOffers();
              page = undefined;
              nextOffset = 0;
              lastQuery = {
                ...lastQuery,
                filters: JSON.stringify(filters),
                offset: 0,
                more: undefined,
                refresh: randomUUID(),
              };
            } else lastQuery = { ...lastQuery, filters: JSON.stringify(filters) };
            message = String(child.returnMap.RETURN_MESSAGE ?? '');
          } catch (error) {
            if (this.#failure || isTerminalHostError(error)) throw this.#failure ?? error;
            if (
              !(error instanceof NativeFunctionDispatchError) &&
              (!(error instanceof StorageError) || ![409, 422].includes(error.status))
            )
              throw error;
            diagnostic =
              '候補の呼出を終了しました: ' +
              (error instanceof Error ? error.message : String(error));
            message = undefined;
          }
        } else if (reply.action === 'link' && xf100) {
          const column = fn.columns.find(({ source }) => source === reply.source);
          const link = column && listLinkedCall(column.options);
          if (!column || !link) throw new StorageError('この列ではリンクを利用できません。', 422);
          const row = offers.get(rowKey(reply.selection.key));
          if (!row || row.revision !== reply.selection.revision || !liveOffer(reply.selection)) {
            diagnostic = '候補を再検索して行を選び直してください。';
            continue;
          }
          if (mode === 'multiple' && reply.selections !== undefined) {
            const keys = new Set<string>();
            const checked = reply.selections.map((item) => {
              const selectedRow = offers.get(rowKey(item.key));
              const key = rowKey(item.key);
              if (
                !selectedRow ||
                selectedRow.revision !== item.revision ||
                !liveOffer(item) ||
                keys.has(key)
              )
                return undefined;
              keys.add(key);
              return selectedRow;
            });
            if (checked.some((item) => !item)) {
              diagnostic = '候補を再検索して行を選び直してください。';
              continue;
            }
            selected = checked as AppRecord[];
          }
          diagnostic = undefined;
          const table = document.tables.find(({ id }) => id === fn.table)!;
          const values = row.replyValues ?? row.values;
          const missing = link.put.filter(({ from }) => values[from] == null);
          if (missing.length)
            diagnostic = '送信できない列: ' + missing.map(({ from }) => from).join(', ');
          const target = listLinkedParameters(document, table, column.options, row);
          const diagnosticsBefore = this.#diagnostics.length;
          let child: BorrowedReturn;
          try {
            child = await this.#invoke(link.functionId, () => target, frame, childTransfer());
            this.#authorize('dispatch', fn.id);
            rules.applyGraph(child.graph);
            if (child.caughtScriptError)
              throw new NativeFunctionDispatchError(child.caughtScriptError);
            if (this.#diagnostics.length > diagnosticsBefore)
              throw new NativeFunctionDispatchError(this.#diagnostics.at(-1)!);
          } catch (cause) {
            if (this.#failure || isTerminalHostError(cause)) throw this.#failure ?? cause;
            if (
              !(cause instanceof NativeFunctionDispatchError) &&
              (!(cause instanceof StorageError) || ![409, 422].includes(cause.status))
            )
              throw cause;
            const reason = cause instanceof Error ? cause.message : String(cause);
            const failure = '子の処理を終了しました: ' + reason;
            diagnostic = failure;
            if (!this.#logs.some((entry) => entry.includes(reason))) append(this.#logs, reason);
            continue;
          }
          const route = child.returnMap.RETURN_TO;
          if (route != null) {
            rules.routeReturnTo(String(route));
            if (route && route !== fn.id) return await close();
          }
        } else if (reply.action === 'button' && xf100) {
          const button = listButtons(document, fn).find(
            ({ id, enabled, action }) =>
              id === reply.source && enabled && (action === 'ADD' || action.startsWith('CALL(')),
          );
          if (!button)
            throw this.#terminal(new Error('Admitted XF100 ADD/CALL button is not enabled.'));
          if (mode === 'multiple' && reply.selections) {
            const keys = new Set<string>();
            const checked = reply.selections.map((item) => {
              const key = rowKey(item.key);
              const row = offers.get(key);
              if (!row || row.revision !== item.revision || !liveOffer(item) || keys.has(key))
                return undefined;
              keys.add(key);
              return row;
            });
            if (reply.selections.length > 200 || checked.some((row) => !row)) {
              diagnostic = '候補を再検索して行を選び直してください。';
              continue;
            }
            selected = checked as AppRecord[];
          }
          const target =
            button.action === 'ADD'
              ? { functionId: fn.attributes.DetailFunction!, parameters: {} }
              : listCallTarget(button.action);
          diagnostic = undefined;
          const diagnosticsBefore = this.#diagnostics.length;
          let child: BorrowedReturn;
          try {
            child = await this.#invoke(
              target.functionId,
              () => target.parameters,
              frame,
              childTransfer(),
            );
            this.#authorize('dispatch', fn.id);
            rules.applyGraph(child.graph);
            if (child.caughtScriptError)
              throw new NativeFunctionDispatchError(child.caughtScriptError);
            if (this.#diagnostics.length > diagnosticsBefore)
              throw new NativeFunctionDispatchError(this.#diagnostics.at(-1)!);
          } catch (cause) {
            if (this.#failure || isTerminalHostError(cause)) throw this.#failure ?? cause;
            if (button.action === 'ADD' || !(cause instanceof NativeFunctionDispatchError))
              throw cause;
            diagnostic = '子の処理を終了しました: ' + cause.message;
            if (!this.#logs.some((entry) => entry.includes(cause.message)))
              append(this.#logs, cause.message);
            continue;
          }
          const route = child.returnMap.RETURN_TO;
          await relistAfterChild(child, route);
          message = listChildMessage(child.returnMap);
          if (route != null) {
            rules.routeReturnTo(String(route));
            if (route && route !== fn.id) return await close();
          }
        } else if (reply.action === 'batchSelection' && retainedBatchMain && !firstReadMore) {
          const rows = checkOffers((live) =>
            [...offers.values()].filter(
              (row) =>
                live(row) &&
                reply.rows.some(
                  (item) => row.revision === item.revision && rowKey(row.key) === rowKey(item.key),
                ),
            ),
          );
          if (rows.length === reply.rows.length) selected = rows;
          else diagnostic = '候補を再検索して行を選び直してください。';
        } else if (reply.action === 'batchSelect' && retainedBatchMain && !firstReadMore) {
          const changed = reply.delta.rows;
          if (
            checkOffers((live) =>
              changed.every(
                (item) => offers.get(rowKey(item.key))?.revision === item.revision && live(item),
              ),
            )
          ) {
            const next = selected.filter(
              (item) => !changed.some((row) => rowKey(item.key) === rowKey(row.key)),
            );
            if (reply.delta.select)
              next.push(...changed.map((row) => offers.get(rowKey(row.key))!));
            if (new Set(next.map((row) => rowKey(row.key))).size === next.length) selected = next;
          }
        } else if (reply.action === 'batch' && !firstReadMore && batch && sublist) {
          if (
            !batchButtons(document, fn, 'main').some(
              ({ action, enabled }) => action === 'NEXT' && enabled,
            )
          )
            throw this.#terminal(new Error('Admitted XF110 NEXT button is not enabled.'));
          if (!reply.rows.length) {
            diagnostic = '候補を再検索して行を選び直してください。';
            continue;
          }
          const held = new Map(selected.map((row) => [rowKey(row.key), row]));
          const picked = checkOffers((live) =>
            reply.rows.map(({ key, revision }) => {
              const id = rowKey(key);
              const item = offers.get(id) ?? held.get(id);
              return item && item.revision === revision && live(item) ? item : undefined;
            }),
          );
          if (picked.some((item) => !item) || new Set(picked).size !== picked.length) {
            diagnostic = '候補を再検索して行を選び直してください。';
            continue;
          }
          const chosen = new Set(picked);
          const rows = [...new Set([...offers.values(), ...selected])].filter((item) =>
            chosen.has(item),
          );
          selected = rows;
          navigation ??= new BatchNavigation(
            batchView!,
            document,
            fn,
            () => offers,
            (key) => withView((view) => currentApplicationRevision(view, fn.id, key)),
          );
          // NEXT can refuse a grouping key before starting any edit rules.
          // Keep the same main offer available for another selection.
          if (retainedBatchMain) {
            try {
              navigation.grouping.assertWritable();
              navigation.grouping.assertKeys(rows);
            } catch (error) {
              if (isTerminalHostError(error) || !(error instanceof StorageError)) throw error;
              diagnostic = error.message;
              continue;
            }
          }
          const outcome = await this.#subList(
            frame,
            fn,
            batchView!,
            rules,
            receiver,
            sublist,
            rows,
            metadata,
            batch,
            navigation,
            snapshot,
            withView,
            () => sublistError,
            () => sublistCancelled,
            () => isClosing || batch.mainIsClosing?.() === true,
          );
          if (outcome) return outcome;
        } else if (
          reply.action === 'select' &&
          !firstReadMore &&
          (mode === 'single' || mode === 'detail')
        ) {
          const chosen = offers.get(rowKey(reply.key));
          if (!chosen || chosen.revision !== reply.revision || !liveOffer(chosen)) {
            diagnostic = '対象レコードが変更されました。再検索してください。';
            continue;
          }
          if (mode === 'single') return await close(chosen);
          const table = document.tables.find((table) => table.id === fn.table)!;
          const target = fn.attributes.DetailFunction!;
          const input = selectionDetailParameters(fn, table, chosen, parameters, document);
          const child = await this.#invoke(target, () => input, frame, childTransfer());
          this.#authorize('dispatch', fn.id);
          rules.applyGraph(child.graph);
          const route = child.returnMap.RETURN_TO;
          await relistAfterChild(child, route);
          message = listChildMessage(child.returnMap);
          if (route != null) {
            rules.mergeReturnMap(child.returnMap, child.graph.returned);
            rules.routeReturnTo(String(route));
            if (route && route !== fn.id) return await close();
          }
        } else throw this.#terminal(new Error('Invalid admitted list action: ' + reply.action));
      }
    } finally {
      offers.clear();
      clearCursor();
      rules.close();
    }
  }

  /** NEXT retains the admitted list's Map/VM, but the SubList has its own reply.
   * A signal does not by itself end a validation or grouped UPDATE tail. */
  async #subList(
    frame: BorrowedFrame,
    fn: ModelFunction,
    db: DatabaseSync,
    rules: RuleExecution,
    main: OwnerClose,
    receiver: OwnerClose,
    selected: AppRecord[],
    metadata: ReturnType<typeof applicationFilterMetadata>,
    batch: BorrowedBatchRegistration,
    nav: BatchNavigation,
    snapshot: () => BorrowedReturn,
    withView: <T>(read: (db: DatabaseSync) => T) => T,
    sublistError: () => boolean,
    sublistCancelled: () => boolean,
    mainClosing: () => boolean,
  ): Promise<BorrowedReturn | undefined> {
    const { coordinator, document } = this.#options;
    const error = (cause: Error) => {
      withView(assertTransactionCheckpointAllowed);
      this.#rewind(frame);
      withView(() => {});
      rules.signalOwnerClose(receiver, { origin: 'native-catch', error: cause });
    };
    const finish = () => {
      rules.setBatchEditing(false);
      if (sublistError()) rules.signalOwnerClose(main, { origin: 'sublist-error' });
      return snapshot();
    };
    const checkpoint = async () => {
      if (mainClosing()) this.#rewind(frame);
      else await this.#commit(frame, { kind: 'native-automatic', decision: 'commit' });
      withView(() => {});
    };
    const grouping = nav.grouping;
    const table = document.tables.find(({ id }) => id === fn.table)!;
    const used = new Set<string>();
    let message = '';
    let messageSeverity: 'error' | undefined;
    rules.setBatchEditing(true);
    try {
      withView((view) => assertMainWrite(view, document.id, table, 'XF110'));
      grouping.assertWritable();
      grouping.assertKeys(selected);
      grouping.prepare(rules);
      nav.enter(
        await applicationBatchRows(
          db,
          fn.id,
          selected,
          rules,
          [],
          {
            onFault: error,
            missing: (text) =>
              rules.signalOwnerClose(receiver, { origin: 'native-catch', error: new Error(text) }),
            isClosed: sublistCancelled,
            isClosing: sublistCancelled,
          },
          this.#options.workspace
            ? () =>
                this.#resumeCooperativeWork(frame, () =>
                  withView(assertTransactionCheckpointAllowed),
                )
            : undefined,
        ),
        (row, sources) => rules.markDetailInputs(row.values, sources),
      );
      if (sublistCancelled()) return finish();
      await grouping.initialize(nav.rows, rules);
      if (sublistCancelled() || sublistError()) return finish(); // readiness, not an UPDATE already in flight
      for (;;) {
        const stepId = randomUUID();
        const dialog: BatchDialog = {
          kind: 'batch',
          functionId: fn.id,
          stage: 'edit',
          title: fn.name,
          message,
          ...(messageSeverity ? { messageSeverity } : {}),
          options: [],
          fields: [],
          parameters: {},
          filters: {},
          metadata,
          selected: selected.map(({ key, revision }) => ({ key, revision })),
          rows: nav.rows,
          editOffset: nav.editOffset,
          editable: nav.rows.map((row) => nav.editable(row)),
          lists: nav.rows.map((row) => nav.lists(row)),
          choices: {},
          buttons: batchButtons(document, fn, 'edit'),
          dependencies: [],
          batch: grouping.input(rules),
        };
        const offered = structuredClone(dialog);
        const wait = coordinator.wait(frame.owner, { stepId });
        if (wait.kind !== 'waiting') throw this.#outcomeError('SubList wait', wait);
        const waiting = { stepId, epoch: wait.retained.epoch };
        let reply: ExecutionReply & { operationId: string };
        try {
          reply = await batch.present({ stepId, dialog: offered });
          this.#authorize('dispatch', fn.id);
        } catch (cause) {
          if (cause === retireBorrowedWait) throw cause;
          const fault = this.#terminal(cause);
          const resumed = coordinator.resume(frame.owner, waiting);
          if (resumed.kind === 'resumed') this.#failFrame(frame, fault);
          else if (resumed.kind === 'terminal')
            throw this.#outcomeError('SubList wait fault', resumed);
          throw fault;
        }
        const resumed = coordinator.resume(frame.owner, waiting);
        if (resumed.kind !== 'resumed') throw this.#outcomeError('SubList resume', resumed);
        withView(() => {});
        if (
          reply.stepId !== stepId ||
          typeof reply.operationId !== 'string' ||
          !reply.operationId ||
          reply.operationId.length > 256 ||
          used.has(reply.operationId)
        ) {
          message = '一括編集の操作は既に終了しています。';
          messageSeverity = 'error';
          continue;
        }
        const checking = reply.action === 'batchCheck';
        const previous =
          batch.presentMain &&
          reply.action === 'batchButton' &&
          dialog.buttons.some(
            ({ id, action, enabled }) => id === reply.source && action === 'PREV' && enabled,
          );
        const updating =
          reply.action === 'batchButton' &&
          dialog.buttons.some(
            ({ id, action, enabled }) => id === reply.source && action === 'UPDATE' && enabled,
          );
        try {
          if (
            !reply.cancel &&
            !checking &&
            !updating &&
            !previous &&
            (!batch.presentMain ||
              ![
                'batchEdit',
                'batchCellPrompt',
                'batchList',
                'batchFieldPrompt',
                'batchFieldList',
              ].includes(reply.action ?? ''))
          )
            throw new StorageError('この一括編集操作は登録されていません。', 422);
          nav.validate(reply, dialog);
          if (
            !reply.cancel &&
            withView((view) =>
              withApplicationRevisionReader(view, fn.id, (read) =>
                nav.rows.some((row) => read(row.key) !== row.revision),
              ),
            )
          )
            throw new StorageError('編集対象が変更されました。再検索してください。', 409);
        } catch (cause) {
          if (isTerminalHostError(cause) || !(cause instanceof StorageError)) throw cause;
          message = cause.message;
          messageSeverity = 'error';
          continue;
        }
        if (used.size >= 10_000) throw webLimitRefusal('一括編集の操作数が上限を超えました。');
        used.add(reply.operationId);
        if (reply.cancel) {
          if (reply.source === 'MENU') rules.routeReturnTo('MENU');
          return finish();
        }
        nav.accept(reply);
        for (const edit of reply.edits ?? []) {
          const row = nav.rows.find(({ key }) => batchRowKey(key) === batchRowKey(edit.key))!;
          rules.markDetailInputs(row.values, Object.keys(edit.values));
          if (edit.binaryInputs?.length) rules.applyBinaryInputs(row.values, edit.binaryInputs);
        }
        if (previous) {
          nav.stage = 'main';
          rules.setBatchEditing(false);
          return undefined;
        }
        if (!checking && !updating) {
          message = '';
          messageSeverity = undefined;
          try {
            const source = reply.source ?? '';
            if (reply.action === 'batchFieldList') {
              await grouping.applyList(source, offered.batch!.lists![source]![reply.choice!]!);
            } else if (reply.action === 'batchFieldPrompt' || reply.action === 'batchCellPrompt') {
              const row =
                reply.selection &&
                nav.rows.find(({ key }) => batchRowKey(key) === batchRowKey(reply.selection!.key));
              const call =
                reply.action === 'batchCellPrompt'
                  ? promptCall(fn.columns.find((column) => column.source === source)!.options)!
                  : undefined;
              const target = call ? recordPromptFunction(document, call) : undefined;
              const request =
                call && target
                  ? {
                      functionId: target.id,
                      parameters: promptParameters(call, (key) => row!.values[key]),
                    }
                  : grouping.promptTarget(source);
              const child = await this.#invoke(
                request.functionId,
                () => ({ ...request.parameters, RETURN_TO: fn.id }),
                frame,
              );
              withView(() => {});
              this.#assertPromptReturned(child);
              const route = child.returnMap.RETURN_TO;
              rules.routeReturnTo(route);
              if (xf100ReturnTo(fn.id, snapshot().returnMap, route).close) return finish();
              if (call && target && row) {
                const mapped = promptResult(call, child.returnMap, document, target, '00');
                nav.applyPrompt(row, mapped, offered);
                rules.markDetailInputs(row.values, Object.keys(mapped));
              } else await grouping.applyPrompt(source, child.returnMap);
              message = listChildMessage(child.returnMap) ?? '';
            } else if (reply.action === 'batchList') {
              const index = nav.rows.findIndex(
                ({ key }) => batchRowKey(key) === batchRowKey(reply.selection!.key),
              );
              const candidate = offered.lists[index]![source]![reply.choice!]!;
              nav.applyList(nav.rows[index]!, source, candidate);
              rules.markDetailInputs(nav.rows[index]!.values, [
                source,
                ...Object.keys(candidate.key),
              ]);
            } else if (reply.action === 'batchEdit')
              message = '編集値を実行中の画面に保持しました。業務データは未保存です。';
          } catch (cause) {
            if (this.#failure || isTerminalHostError(cause)) throw this.#failure ?? cause;
            if (!(cause instanceof StorageError) && !(cause instanceof NativeFunctionDispatchError))
              throw cause;
            message = cause.message;
            messageSeverity = 'error';
          }
          continue;
        }
        // XF110_SubList:1320–1360,1449–1452 runs the actual BU rules even
        // during CHECK. Only generated persistence is skipped below.
        if (checking) this.#sublistValidationDepth++;
        const validation = await applicationValidateBatchRows(
          db,
          fn.id,
          nav.rows,
          rules,
          grouping.configuration?.links.map(({ source }) => source),
          error,
        ).finally(() => {
          if (checking) this.#sublistValidationDepth--;
        });
        if (!sublistCancelled()) {
          try {
            await grouping.check(rules, nav.rows);
          } catch (cause) {
            if (isTerminalHostError(cause) || !(cause instanceof FieldValidationError)) throw cause;
            validation.errors.push(cause.message);
          }
        }
        if (sublistCancelled()) return finish();
        if (checking || validation.errors.length) {
          snapshot(); // Preflight the live Maps before a continuing CHECK checkpoint.
          await checkpoint();
          if (sublistError() || main.lastSignal || mainClosing()) return finish();
          message =
            validation.errors.join('\n') ||
            '全行の更新検査が完了しました。業務データは未保存です。';
          messageSeverity = undefined;
          continue;
        }
        const inserted = await applicationUpdateBorrowedBatch(
          db,
          document,
          rules,
          grouping,
          nav.rows,
          validation.prepared,
          async (target, parameters) => {
            try {
              await this.#invoke(target, () => parameters, frame);
            } catch (cause) {
              if (!(cause instanceof NativeFunctionDispatchError)) throw cause;
              // Local group-call catch stops later group dispatch, not UPDATE.
              error(cause);
              return false;
            }
            withView(() => {});
            return true; // Ignore every returned child Map and its routing.
          },
          this.#options.reserveBatchNumbers && (() => this.#options.reserveBatchNumbers!(fn.id)),
        );
        // Reaching UPDATE overrides SubList ERROR. Prepare the parent's final
        // NEXT reply (including its graph) before settling; no guest work on delivery.
        rules.setBatchEditing(false);
        rules.mergeReturnMap({
          RETURN_CODE: '20',
          RETURN_MESSAGE:
            `${nav.rows.length}件の${table.name}を更新しました。` +
            (inserted
              ? `${inserted}件の${grouping.configuration!.table.name}を登録しました。`
              : ''),
        });
        const result = snapshot();
        await checkpoint();
        return result;
      }
    } catch (cause) {
      if (this.#failure || isTerminalHostError(cause)) throw this.#failure ?? cause;
      if (!isRuleBodyError(cause) && !(cause instanceof BatchAfterWriteError)) throw cause;
      error(cause);
      return finish(); // outer AU/AC catch did not reach UPDATE or its checkpoint
    }
  }

  async #frame(
    frame: BorrowedFrame,
    fn: ModelFunction,
    parameters: ScriptParameters,
    transfer?: MapTransfer,
    console?: BorrowedConsole,
  ): Promise<BorrowedReturn> {
    const { document, coordinator } = this.#options;
    const shared = scriptFunctionsText(document.scripts);
    const rawSource = startScriptSource(
      fn.scripts.filter((script) => script.event === 'execute' && script.attributes.Hold !== 'T'),
      shared,
    );
    const source = rawSource === undefined ? undefined : compatibleScript(rawSource);
    // The coordinator finishes this exact receiver's scope on return and
    // rebinds it on rewind/commit. It has no guest or SQL effects of its own.
    let projection: RegisteredOfferProjection | undefined = new RegisteredOfferProjection(
      coordinator,
      frame.owner,
      document,
    );
    const repeatedScript =
      console?.mode === 'schedule' && source !== undefined ? xf000TimerProgram(source) : undefined;
    const vm = await newAsyncContext();
    vm.runtime.setMemoryLimit(16 * 1024 * 1024);
    vm.runtime.setMaxStackSize(256 * 1024);
    let deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    let hostPending = false;
    let dialogRetired = false;
    const checkpointRetired = () =>
      dialogRetired ||
      (this.#retiredCheckpoint !== undefined &&
        (!this.#rootFinished || this.#retiredCheckpoint === frame.owner));
    let interrupted = false;
    vm.runtime.setInterruptHandler(() => {
      if (hostPending) return false;
      if (checkpointRetired()) return true;
      return (interrupted ||= Date.now() > deadline);
    });
    const onGuestTurn = () => {
      if (checkpointRetired()) throw retireBorrowedWait;
      if (hostPending || !projection || projection.serializing)
        throw new Error('Borrowed XF000 is not on its guest turn.');
      if (Date.now() > deadline) throw new RuleVMError('スクリプトエンジンを中断しました。');
      if (++this.#operations > 10000)
        throw webLimitRefusal('処理のAPI呼出回数が上限を超えました。');
      this.#authorize('dispatch', frame.functionId);
    };
    const checkConnection = (view: DatabaseSync) => {
      if (isOfferProjection(view))
        throw new Error('Borrowed XF000 bridge is not allowed during serialization.');
      authorizeConnection(view);
    };
    const guard = () => {
      onGuestTurn();
      this.#manual(frame, checkConnection);
    };
    const host = <T>(work: () => T) => {
      try {
        guard();
        return work();
      } catch (error) {
        throw this.#terminal(error);
      }
    };
    let latch = false;
    const markDirty = (write: boolean, result: unknown) => {
      if (write && typeof result === 'number' && result > 0 && frame.timerWrites)
        frame.timerWrites.dirty = true;
    };
    let cancelMessage = '';
    let modalReturned = false;
    let borrowedUnder: ConsoleWait | undefined;
    let consoleResult: BorrowedReturn | undefined;
    let dispatchError: NativeFunctionDispatchError | undefined;
    let boot: ReturnType<typeof createXf000VmOwner> | undefined;
    let errorReader: QuickJSHandle | undefined;
    let protectedRead: QuickJSHandle | undefined;
    const unwrap = (result: ReturnType<QuickJSContext['evalCode']>, label: string) => {
      if (checkpointRetired()) {
        (result.error ?? result.value).dispose();
        throw retireBorrowedWait;
      }
      if (this.#failure) {
        (result.error ?? result.value).dispose();
        throw this.#failure;
      }
      if (interrupted) {
        (result.error ?? result.value).dispose();
        throw new RuleVMError('interrupted');
      }
      if (!result.error) return result.value;
      using error = result.error;
      if (protectedRead) {
        using match = vm.unwrapResult(vm.callFunction(protectedRead, vm.undefined, error));
        if (vm.typeof(match) === 'string')
          throw this.#terminal(new ProtectedFieldReadError(vm.getString(match)));
      }
      const detail = errorReader && readGuestError(vm, errorReader, error);
      if (detail?.name === 'InternalError' || Date.now() > deadline)
        throw new RuleVMError(detail?.message ?? 'スクリプトエンジンを中断しました。');
      throw new Error(fn.id + ' / ' + label + ': ' + (detail?.message ?? 'スクリプトエラー'));
    };
    const command = (name: string) => {
      using action = vm.newString(name);
      return unwrap(vm.callFunction(boot!.command, vm.undefined, action), name);
    };
    const snapshot = (...updates: string[]): BorrowedReturn => {
      try {
        // The transfer snapshot is still descriptor-only. Its preflight must
        // stay on the registered lane, rather than the legacy savepoint.
        const raw = boot!.snapshot!(...updates);
        const returnMap = validateReturnMap(readCallWireParameters(raw.returnMap), fn.id);
        return {
          parameters: readCallWireParameters(raw.parameters),
          returnMap,
          graph: raw.graph,
          normalErrorReturn: returnMap.RETURN_CODE === '99',
        };
      } catch (error) {
        throw this.#terminal(error);
      }
    };
    const sealConsole = () => {
      if (!console?.visible) return;
      this.#archivedConsoleLines.push(...console.lines.map(({ display }) => display));
      const overflow = Math.max(0, this.#archivedConsoleLines.length - 200);
      this.#archivedConsoleOmitted += console.omitted + overflow;
      if (overflow) this.#archivedConsoleLines.splice(0, overflow);
      if (frame.depth === 0 && fn.id === this.functionId)
        this.#closedConsole = this.#consoleState(fn, console);
      console.visible = false;
    };
    const closeMessage = (map: ScriptParameters) => {
      if (map.RETURN_MESSAGE != null && map.RETURN_MESSAGE !== '') appendLog(listChildMessage(map));
      sealConsole();
    };
    const nativeClose = (maps: BorrowedReturn) => {
      if (latch) {
        // Validate before writing sticky 99 to the live Map, never to a wire copy.
        using updated = command('returnCode');
        if (!vm.eq(updated, vm.true))
          throw terminalHostError(new Error('Owner close: registered return Map update refused.'));
        // XF000:481–496,752–769: adopting a returned 99 can latch a SQL
        // rewind without invalidating the PDF owned by that exact return.
        // A thrown caller fault takes the separate native catch below.
        this.#rewind(frame, [maps.returnMap.OUTPUT_ID]);
      }
      closeMessage(maps.returnMap);
      if (latch) this.#observeNativeClose(fn.id, '99');
    };
    const receiver = new OwnerClose(
      'XF000',
      (signal) => {
        latch = true;
        this.#rewind(frame);
        const diagnostic =
          signal.origin === 'operator-constructor'
            ? signal.diagnostic
            : 'error' in signal
              ? signal.error.message
              : undefined;
        if (diagnostic) {
          this.#diagnostics.push(boundedConsoleText(diagnostic).text);
          if (this.#diagnostics.length > 200) this.#diagnostics.shift();
        }
        closeMessage(snapshot().returnMap);
        this.#observeNativeClose(fn.id, '99');
      },
      console ? undefined : { coordinator, owner: frame.owner },
    );
    if (console) {
      // The guest setter stays bound to one exact receiver across modal hide.
      // Only its host-only transaction binding follows an admitted tick borrow.
      Object.defineProperty(receiver, 'transaction', {
        get: () => projection && Object.freeze({ coordinator, owner: frame.owner }),
        configurable: false,
      });
    }
    const wire = (value: unknown) => {
      const prepared =
        value && typeof value === 'object' ? this.#preparedWriteReturns.get(value) : undefined;
      return vm.newString(prepared ?? JSON.stringify(value ?? null));
    };
    const appendLog = (text: string) => {
      if (!text) return;
      const bounded = boundedConsoleText(text);
      if (console || this.#visibleConsoles.size) {
        this.#logs.push(...bounded.text.split('\n'));
        const overflow = Math.max(0, this.#logs.length - 199);
        this.#consoleProcessOmitted += overflow + bounded.omittedLines;
        if (overflow) this.#logs.splice(0, overflow);
      } else {
        this.#logs.push(bounded.text);
        if (this.#logs.length > 200) this.#logs.shift();
      }
    };
    const consoleLine = (text: string, replace = false) => {
      if (console) this.#consoleLine(console, text, replace);
    };
    const target = (schedule: ConsoleSchedule) => {
      const parsed = parseTimerOption(schedule.time);
      if (parsed.kind !== 'schedule') throw new Error('TimerOption: 時刻を指定してください。');
      const next = nextTimerTarget(parsed.schedule, {
        timeZone: console!.clock.timeZone,
        now: console!.clock.now(),
        repeat: schedule.repeat,
        alreadyRun: false,
        runOnOffDays: schedule.runOnOffDays,
        calendar: {
          configured: console!.calendar.calendarConfigured,
          offDates: console!.calendar.offDates,
        },
      });
      if (next === undefined) throw new Error('次のタイマー時刻がありません。');
      return next;
    };
    const stop = () => {
      if (console) this.#stopConsole(console);
    };
    const admit = (wait?: ConsoleWait, lender?: ConsoleWait) => {
      if (wait) {
        const failure = this.#resumeConsole(wait);
        if (failure) return failure;
      } else {
        // A hidden task has no right of its own while idle. At a visible
        // console wait, reclaim that exact turn without resuming its guest,
        // then borrow as its leaf. Checkpoint rebase now covers both scopes.
        const depth = lender ? lender.frame.depth + 1 : 0;
        if (depth >= 16) throw new StorageError('XF000 console turn is busy.', 409);
        if (lender) {
          const failure = this.#resumeConsole(lender);
          if (failure) return failure;
        }
        const outcome = coordinator.borrow(frame.id, lender?.frame.owner);
        if (outcome.kind === 'refused') {
          if (lender) {
            try {
              this.#parkConsole(lender);
            } catch (cause) {
              const error = this.#terminal(cause);
              this.#failFrame(lender.frame, error);
              return error;
            }
          }
          throw new StorageError('XF000 console turn is ' + outcome.reason + '.', 409);
        }
        if (outcome.kind !== 'owned') return this.#outcomeError('console admission', outcome);
        // The old modal lease has ended. Do not test the retired parent's
        // view against an independently admitted tick, or a different lender.
        frame = Object.freeze({
          ...frame,
          owner: outcome.owner,
          depth,
          checkView: lender?.frame.checkView,
        });
        borrowedUnder = lender;
      }
      try {
        this.#authorize('dispatch', frame.functionId);
        if (!wait && !lender && this.#options.bindDetachedTimer)
          coordinator.manual(frame.owner, this.#options.bindDetachedTimer);
        this.#manual(frame, checkConnection);
        if (!wait) {
          evaluators.rebindOwner(frame.owner);
          projection = new RegisteredOfferProjection(coordinator, frame.owner, document);
        }
      } catch (error) {
        return this.#terminal(error);
      }
    };
    const statementTurn = frame.statements?.turn;
    const evaluators = new TableEvaluators(
      { coordinator, owner: frame.owner },
      document,
      fn.id,
      undefined,
      undefined,
      statementTurn,
      this.#options.dialog !== undefined,
      false,
      appendLog,
    );
    const nativeEvaluator = ownerEvaluatorBoundary(
      evaluators,
      () => receiver,
      (owner, signal) => boot!.close!.signal(owner, signal),
      () => {
        this.#manual(frame, (view) => this.#assertCommitView(view));
        snapshot();
      },
      this.#options.dialog !== undefined,
    );
    // Preserve the native catchable read-only exception for DB-tagged
    // controls. Filter preferences already use an independent sidecar.
    const remoteControls = new Set<string>(
      (
        [
          ['setSystemVariant', 'VariantsTable'],
          ['setFilterValue', 'UserFilterValueTable'],
        ] as const
      )
        .filter(([, control]) =>
          document.tables.some(
            (table) => table.id === document.attributes[control] && !!table.attributes.DB,
          ),
        )
        .map(([method]) => method),
    );
    const sessionMethods = borrowedSessionMethods;
    const files = scriptFileOperators();
    try {
      using sessionBridge = vm.newFunction('__session', (request) =>
        host(() => {
          const { name, args } = admittedSessionRequest(
            JSON.parse(primitiveGuestString(vm, request)),
            sessionMethods,
          );
          const began = Date.now();
          try {
            const result = this.#manual(frame, (view) => {
              authorizeConnection(view);
              if (name === 'setSystemVariant')
                return writeBorrowedSystemVariant(view, document, args[0], args[1]);
              const numbers = {
                ...this.#options.sessionNumbers,
                getNextNumber:
                  this.#options.getNextNumber ?? this.#options.sessionNumbers?.getNextNumber,
              };
              return fileOperatorMethods.includes(name)
                ? files(view, name, args)
                : sessionApi(view, document, undefined, undefined, numbers)[name]!(...args);
            });
            if (regulatedSessionMethods.includes(name)) deadline += Date.now() - began;
            return wire(result);
          } catch (error) {
            if (
              remoteControls.has(name) &&
              !isTerminalHostError(error) &&
              error instanceof ReadOnlySubDbWrite
            )
              return { error: vm.newError(error.message) };
            throw error;
          }
        }),
      );
      using evaluator = vm.newFunction('__evaluator', (request) =>
        host(() => {
          const input = JSON.parse(primitiveGuestString(vm, request)) as EvaluatorRequest;
          const release =
            input.action === 'persistWrite' && statementTurn
              ? bindOperatorStatementLog(statementTurn, (entry) =>
                  appendLog(formatStatementDiagnostic(entry)),
                )
              : undefined;
          try {
            const result = nativeEvaluator.request(input);
            if (
              input.action === 'persistWrite' &&
              result &&
              typeof result === 'object' &&
              'after' in result &&
              result.after
            )
              markDirty(true, 'count' in result ? result.count : undefined);
            return wire(result);
          } catch (error) {
            const terminal = Boolean(isTerminalHostError(error));
            if (error instanceof ReadOnlySubDbWrite && !terminal)
              return { error: vm.newError(error.message) };
            if (terminal || !(error instanceof ProtectedFieldReadError)) throw error;
            const exception = vm.newError(error.message);
            try {
              using message = vm.newString(error.message);
              vm.unwrapResult(
                vm.callFunction(protectedRead!, vm.undefined, [exception, message]),
              ).dispose();
              return { error: exception };
            } catch (registrationError) {
              exception.dispose();
              throw registrationError;
            }
          } finally {
            release?.();
          }
        }),
      );
      using evaluatorCompile = vm.newFunction('__evaluatorCompile', (request) =>
        host(() =>
          wire(
            nativeEvaluator.program(
              JSON.parse(primitiveGuestString(vm, request)) as EvaluatorProgramRequest,
            ),
          ),
        ),
      );
      using table = vm.newFunction('__table', () =>
        host(() => {
          throw terminalHostError(
            new Error('Borrowed XF000 cannot use the legacy TableOperator bridge.'),
          );
        }),
      );
      using dynamic = vm.newFunction('__dynamicProgram', (request) =>
        host(() =>
          wire(xf000DynamicProgram(JSON.parse(primitiveGuestString(vm, request)), shared, fn.id)),
        ),
      );
      using refuseTransport = vm.newFunction('__refuseGuestTransport', (detail) => {
        throw this.#terminal(
          new Error(
            'Webのスクリプト転送ではこの値を読み取れません: ' + primitiveGuestString(vm, detail),
          ),
        );
      });
      using adapterRefusal = vm.newFunction('__adapterRefusal', (error) => {
        this.#terminal(adapterTransferError(vm, error));
      });
      const operatorHost = (work: () => QuickJSHandle) => {
        try {
          guard();
          return work();
        } catch (error) {
          if (error instanceof IndependentNativeException) throw error.error;
          if (error instanceof PublicOperatorConstructionError && !isTerminalHostError(error))
            throw error;
          if (isIndependentOperatorNativeException(error) && !isTerminalHostError(error))
            throw error;
          throw this.#terminal(error);
        }
      };
      using borrowed = vm.newFunction('__borrowedXf000', (request) =>
        operatorHost(() => {
          const input = JSON.parse(primitiveGuestString(vm, request)) as BorrowedRequest;
          switch (input.action) {
            case 'construct': {
              const result = this.#manual(frame, (view) =>
                this.#options.classifyOperator(view, document, input.request),
              );
              if (result.outcome === 'refusal') throw result.error;
              if (result.outcome === 'constructor-failure') {
                if (result.receiver === 'owner')
                  boot!.close!.signal(receiver, {
                    origin: 'operator-constructor',
                    diagnostic: result.diagnostic,
                  });
                return wire(null);
              }
              return wire(result);
            }
            case 'order':
              // Neutral admission only, before the operator's mutable order is set.
              operatorInputLimit('setOrderBy', input.length);
              return wire(null);
            case 'execute':
              if (input.receiver !== 'owner')
                throw terminalHostError(
                  new Error('Independent Session operator cannot use the owner statement lane.'),
                );
              return wire(
                this.#manual(frame, (view) => {
                  const { request } = input;
                  const write = isWorkspaceWrite({ input: request, functionId: fn.id });
                  if (!request.renderSql && !request.resolveTable) {
                    const result = executeWorkspaceOperator(view, {
                      input: request,
                      functionId: fn.id,
                      statement: { notice: appendLog },
                    });
                    if (result !== undefined) {
                      markDirty(write, result);
                      return result;
                    }
                  }
                  const turn = frame.statements?.turn;
                  if (!turn) {
                    const result = executeTableOperator(view, document, input.request, fn.id, {
                      throwWriteFailure: true,
                    });
                    markDirty(write, result);
                    return result;
                  }
                  // Bind diagnostics only during this lexical statement, not
                  // across a wait or when the connection is lent to a child.
                  const release = bindOperatorStatementLog(turn, (entry) =>
                    appendLog(formatStatementDiagnostic(entry)),
                  );
                  try {
                    // The workspace owns row/audit/version effects; the shared
                    // bridge still reports the actual statement effect to turn.
                    const result = dispatchTableOperator(
                      view,
                      document,
                      input.request,
                      fn.id,
                      () => {},
                      turn,
                    );
                    markDirty(write, result);
                    return result;
                  } finally {
                    release();
                  }
                }),
              );
            case 'routeClose':
              nativeClose(snapshot());
              return wire(null);
            case 'latch':
              latch = true;
              return wire(null);
            case 'dispatchCatch': {
              const error = dispatchError;
              dispatchError = undefined;
              if (!error) throw new Error('No native XF000 dispatch exception.');
              boot!.close!.signal(receiver, { origin: 'native-catch', error });
              return wire(null);
            }
            default:
              throw terminalHostError(new Error('Invalid XF000 owner routing action.'));
          }
        }),
      );
      let activity = executionActivityScope();
      using control = vm.newAsyncifiedFunction('__control', (kind, request) => {
        const input = host((): BorrowedControl & { blockedCheckpoint?: boolean } => {
          const action = primitiveGuestString(vm, kind);
          const args = JSON.parse(primitiveGuestString(vm, request)) as unknown[];
          if (!Array.isArray(args)) throw new Error('Invalid borrowed XF000 control arguments.');
          if (this.#options.externalScript && isExternalScriptInteraction(action, args))
            throw externalScriptInteraction();
          const checkpoint =
            action === 'commit' || action === 'rollback' || action === 'copyTableRecords';
          const blockedCheckpoint =
            checkpoint &&
            (evaluators?.inOperation ||
              this.#evaluatorChildDepth > 0 ||
              this.#sublistValidationDepth > 0);
          if ((action === 'commit' || action === 'copyTableRecords') && !blockedCheckpoint)
            snapshot(); // fallible Map preflight before requesting a receipt
          return { action, args, blockedCheckpoint };
        });
        if (input.blockedCheckpoint)
          return Promise.resolve({
            error: vm.newError(
              evaluators?.inOperation || this.#evaluatorChildDepth > 0
                ? 'TableEvaluatorの更新ルール内では取引の確定・取消はできません。'
                : '入力確認中は共有取引を確定・取消できません。',
            ),
          });
        const began = Date.now();
        hostPending = true;
        return (async () => {
          try {
            let result: unknown;
            recordActivityLine(activity, input.action, input.args);
            switch (input.action) {
              case 'progressStart':
              case 'progressIncrement':
              case 'progressEnd':
              case 'progressTick':
                progressControl(activity, input, true);
                await yieldActivityProgress(activity, input.action === 'progressTick');
                break;
              case 'call':
              case 'sessionCall':
                {
                  if (
                    input.action === 'sessionCall' &&
                    !document.functions.some(({ id }) => id === input.args[0])
                  ) {
                    // Session.FunctionLauncher rejects an unknown action before it
                    // opens a child. Deliver an ordinary guest exception, not a
                    // transaction/host failure or a fabricated Map99.
                    readCallWireParameters(input.args[1]);
                    result = { dispatchFailure: '呼び出す機能がありません。' };
                    break;
                  }
                  const atomic = this.#options.dialog && evaluators?.inOperation;
                  const checking = atomic && evaluators!.checking;
                  if (atomic) this.#evaluatorChildDepth++;
                  if (checking) this.#evaluatorReportPreviewDepth++;
                  try {
                    result = await this.#invoke(
                      String(input.args[0]),
                      () => readCallWireParameters(input.args[1]),
                      frame,
                      input.args[2] as MapTransfer,
                    );
                  } finally {
                    if (checking) this.#evaluatorReportPreviewDepth--;
                    if (atomic) this.#evaluatorChildDepth--;
                  }
                }
                break;
              case 'checklist':
              case 'workspaceFile':
                result = await this.#auxiliaryDialog(frame, input.action, input.args);
                break;
              case 'dialog':
                result = await this.#scriptDialog(
                  frame,
                  input.args[0],
                  evaluators?.inOperation ? { checking: evaluators.checking } : undefined,
                );
                break;
              case 'copyTableRecords':
                this.#manual(frame, (view) => this.#assertCommitView(view));
                this.#authorize('commit', frame.functionId);
                result = await copySessionTable(
                  {
                    view: (work) =>
                      this.#manual(frame, (view) => {
                        this.#assertCommitView(view);
                        return work(view);
                      }),
                    commit: () => this.#commit(frame),
                    rollback: () => this.#rewind(frame),
                    wrote: (count) => markDirty(true, count),
                  },
                  document,
                  fn.id,
                  input.args,
                );
                break;
              case 'commit':
                await this.#commit(frame);
                break;
              case 'rollback':
                this.#rewind(frame);
                break;
              case 'cancel':
                latch = true; // cancelWithMessage is only a latch (XF000:571–577)
                if (input.args[0]) cancelMessage = String(input.args[0]);
                appendLog(String(input.args[0] ?? ''));
                if (console?.visible) consoleLine(cancelMessage);
                break;
              case 'status':
                if (console?.visible)
                  consoleLine(String(input.args[0] ?? ''), input.args[1] === true);
                else appendLog(String(input.args[0] ?? ''));
                break;
              case 'log':
                appendLog(String(input.args[0] ?? ''));
                break;
              default:
                throw invalidBorrowedControl('XF000', input.action);
            }
            this.#authorize('dispatch', frame.functionId);
            // Rebase/child return can supply a different view and right.
            this.#manual(frame, checkConnection);
            deadline += Date.now() - began;
            return wire(result);
          } catch (error) {
            if (error === retireBorrowedWait) {
              dialogRetired = true; // Asyncify must not resume guest catch/finally.
              this.#abandonExecution(frame);
              return vm.null; // Private control ABI: force the VM interrupt before guest resumption.
            }
            if (error instanceof NativeFunctionDispatchError) {
              if (input.action !== 'call') throw error;
              // Use the VM only after Asyncify returns to its own guest stack.
              dispatchError = error;
              return wire(null);
            }
            throw this.#terminal(error);
          } finally {
            hostPending = false;
          }
        })();
      });
      const independent = this.#independentFor(() => frame);
      const independentReplay =
        independent &&
        installIndependentOperators(
          vm,
          independent,
          fn.id,
          (run) => {
            try {
              guard();
            } catch (error) {
              throw this.#terminal(error);
            }
            try {
              return run();
            } catch (error) {
              if (isTerminalHostError(error)) throw this.#terminal(error);
              throw error;
            }
          },
          appendLog,
        );
      if (independent)
        installWorkspaceSqlReplay(
          vm,
          operatorHost,
          document,
          fn.id,
          (work) => this.#manual(frame, work),
          (input, replay, replayInputs) =>
            this.#manual(frame, (view) => {
              const result = executeWorkspaceOperator(view, {
                input,
                functionId: fn.id,
                statement: { notice: appendLog, replay, replayInputs },
              });
              if (result === undefined) throw new Error('No registered workspace replay lane.');
              markDirty(isWorkspaceWrite({ input, functionId: fn.id }), result);
              return result;
            }),
          independentReplay,
          (input) => evaluators.diagnostic(input),
        );
      boot = createXf000VmOwner(
        vm,
        fn.id,
        sessionMethods,
        parameters,
        transfer,
        [
          sessionBridge,
          table,
          evaluator,
          evaluatorCompile,
          dynamic,
          control,
          refuseTransport,
          adapterRefusal,
          vm.undefined,
        ],
        unwrap,
        {
          receiver: () => receiver,
          withConnection: (check) => this.#manual(frame, check),
          projection: console ? () => projection : projection,
          guard: onGuestTurn,
          failure: () => this.#failure,
          rememberFailure: (error) => {
            this.#terminal(error);
          },
        },
        undefined,
        {
          session: sessionBridge,
          dynamic,
          control,
          dispatch: borrowed,
          independentSessionOperators: !!independent,
          workspaceReplay: !!independent,
          publicRaw: this.#options.publicRaw,
          evaluator: { request: evaluator, compile: evaluatorCompile },
        },
      );
      errorReader = command('errorReader');
      protectedRead = command('protectedRead');
      if (console) {
        for (;;) {
          const releasing = !console.visible && !modalReturned;
          const handoff = () => {
            modalReturned = true;
            console.modal.resolve(consoleResult!);
          };
          if (!console.visible) {
            // Handoff is only retirement + wire capture at the safe turn tail.
            // The close site already applied the old latch (if any).
            if (projection) {
              if (evaluators.hasPendingOperations)
                throw terminalHostError(
                  new Error('An Evaluator operation outlived its console turn.'),
                );
              this.#returnBorrow(frame);
              projection = undefined;
              if (borrowedUnder) {
                // Keep the same logical offer. Park the parent under the
                // current epoch, without applying input or dispatching it.
                this.#parkConsole(borrowedUnder);
                borrowedUnder = undefined;
              }
            }
            if (!console.schedule?.armed || this.#retiringConsoles) {
              if (releasing) handoff();
              else this.#emit({ kind: 'timer-finished', consoleId: frame.id });
              return consoleResult!;
            }
          }
          if (this.#retiringConsoles) throw retireBorrowedWait;
          // Register a hidden offer before the parent continues, but do not
          // deliver it instead of the parent's eventual action/return reply.
          const waiting = this.#waitConsole(frame, fn, console, !releasing, target, admit);
          if (releasing) handoff();
          const step = await waiting;
          if (!step) return consoleResult!; // A dormant task was retired on terminal failure.
          const { action, schedule } = step;
          if (action.kind === 'stop') {
            stop();
            continue;
          }
          deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
          this.#operations = 0;
          if (action.kind === 'exit' || action.kind === 'menu' || action.kind === 'window') {
            stop(); // A real user close first fences the schedule.
            const updates = [
              ...(action.kind === 'menu' ? ['returnToMenu'] : []),
              ...(action.kind === 'exit' && console.mode === 'console' && !console.executed
                ? ['consoleBeforeStartExit']
                : []),
            ];
            // Do not repair a malformed Map on Exit, any more than on a tick.
            const maps = snapshot();
            const closed = updates.length ? snapshot(...updates) : maps;
            nativeClose(closed);
            consoleResult = latch ? snapshot() : closed;
            continue;
          }
          if (action.kind === 'start') {
            console.executed = true;
            console.canStart = false;
            if (schedule) {
              console.schedule = { ...schedule, generation: ++this.#timerGeneration };
              if (schedule.armed) {
                consoleLine('次回の実行予定: ' + new Date(schedule.target!).toISOString());
                continue;
              }
            }
          }
          const firedGeneration = action.kind === 'due' ? action.generation : undefined;
          // Adapter preflight is not part of the authored task's native catch.
          if (repeatedScript) command('timerBindings').dispose();
          consoleLine('処理を開始しました。');
          const tickCommand = boot.command;
          const evaluateTick = async () => {
            if (repeatedScript) {
              unwrap(
                await callGuestAsync(
                  vm,
                  tickCommand,
                  ['timer', repeatedScript.text, repeatedScript.names],
                  'timer script',
                ),
                'timer script',
              ).dispose();
            } else if (source !== undefined) {
              unwrap(await vm.evalCodeAsync(source, 'console script'), 'console script').dispose();
            }
            const result = snapshot();
            if (
              source !== undefined &&
              (console.mode !== 'schedule' || !console.visible) &&
              !latch &&
              frame.timerWrites?.dirty &&
              result.returnMap.RETURN_CODE !== '99'
            )
              throw new Error(
                '未確定の変更を取り消しました。処理定義でinstance.commit()を実行してください。',
              );
            return result;
          };
          let tickResult: BorrowedReturn | undefined;
          try {
            if (source !== undefined) {
              const tracker = !console.visible && this.#options.activity?.();
              tickResult = tracker
                ? await tracker.invoke(
                    { frameId: randomUUID(), functionId: fn.id, depth: frame.depth },
                    async () => {
                      const previous = activity;
                      activity = executionActivityScope();
                      try {
                        return await evaluateTick();
                      } finally {
                        activity = previous;
                      }
                    },
                    frame.id,
                    true,
                  )
                : await evaluateTick();
            }
          } catch (error) {
            if (this.#failure || isTerminalHostError(error) || error instanceof RuleVMError)
              throw this.#failure ?? error;
            guard();
            snapshot();
            // TimerTaskScript's exception helper rolls back and closes; it
            // does not get to the successful Stop/rearm branch (1166–1187).
            this.#rewind(frame);
            const diagnostic = error instanceof Error ? error : new Error(String(error));
            consoleLine(diagnostic.message);
            if (frame.depth === 0 && fn.id === this.functionId)
              this.#closedConsoleError = boundedConsoleText(diagnostic.message).text;
            stop();
            boot.close!.signal(receiver, { origin: 'native-catch', error: diagnostic });
            consoleResult = snapshot();
            continue;
          }
          guard();
          consoleResult = tickResult ?? snapshot();
          if (source !== undefined) {
            const { returnMap } = consoleResult;
            if (returnMap.RETURN_CODE === '99') latch = true;
            if (console.visible) {
              if (returnMap.RETURN_MESSAGE != null && returnMap.RETURN_MESSAGE !== '') {
                consoleLine(listChildMessage(returnMap));
                consoleResult = snapshot('removeMessage');
              } else {
                consoleLine(
                  latch
                    ? ['処理は異常終了しました。', cancelMessage].filter(Boolean).join(' ')
                    : '処理は正常に完了しました。',
                );
              }
            }
          }
          const current = console.schedule;
          if (current?.armed && current.generation === firedGeneration) {
            if (current.repeat) {
              const next = target(current);
              console.schedule = { ...current, target: next };
              consoleLine('次回の実行予定: ' + new Date(next).toISOString());
            } else stop();
          }
        }
      }
      try {
        if (source !== undefined)
          unwrap(
            await vm.evalCodeAsync(
              activity && !this.#options.externalScript && !console
                ? cooperativeScript(source)
                : source,
              'execute script',
            ),
            'execute script',
          ).dispose();
      } catch (error) {
        if (this.#failure || isTerminalHostError(error)) throw this.#failure ?? error;
        guard();
        const adopted = snapshot();
        const caughtScriptError = error instanceof Error ? error.message : String(error);
        // XF000:579–601: the outer native helper rolls back, then invokes the
        // setter (which closes/rewinds again). No normal execute close follows.
        if (this.#options.dialog) appendLog(caughtScriptError);
        const abandonedId = adopted.returnMap.OUTPUT_ID;
        const abandonedReport =
          typeof abandonedId === 'string' ? this.#reportOutputs.get(abandonedId) : undefined;
        const hadFilename = abandonedReport?.hadFilenameAtFault;
        if (frame.depth === 0) {
          this.#hideReportOutputs = true;
          this.#discardUnreceiptedReports(() => true);
        }
        this.#rewind(frame);
        boot.close!.signal(receiver, {
          origin: 'native-catch',
          error: error instanceof Error ? error : new Error(String(error)),
        });
        const result = snapshot();
        if (abandonedReport && hadFilename !== undefined && frame.depth === 0) {
          // Public root failure result cannot advertise an abandoned handle.
          // Preserve a filename already set during collection, but not one
          // introduced only while assembling the unpublished PDF.
          delete result.returnMap.OUTPUT_ID;
          if (!hadFilename && result.returnMap.FILE_NAME === abandonedReport.output.name)
            delete result.returnMap.FILE_NAME;
        }
        return { ...result, caughtScriptError };
      }
      guard();
      const maps = snapshot();
      // XF000.runScript:752–769 latches a 99 left by the successful body,
      // independently of any earlier setter or instance-child return.
      // The InputDialog exchange owns a real cancellation scope around this
      // child. A plain returned 99 cancels that exchange, not its caller's SQL
      // (in particular, not the evaluator row already inserted before AC).
      if (source !== undefined && maps.returnMap.RETURN_CODE === '99' && !frame.inputExchange)
        latch = true;
      if (this.#options.externalScript && frame.depth === 0)
        assertExternalScriptClose(maps.returnMap);
      if (this.#options.externalScript && frame.depth === 0 && !latch) {
        if (!coordinator.cleanManualRoot(frame.owner))
          throw this.#terminal(
            new StorageError(
              '外部実行で未確定の変更を取り消しました。明示的に commit() してください。',
              422,
            ),
          );
        // An isolated HTTP call must not carry read dependencies into the
        // next call's checkpoint. This clean rewind publishes no receipt.
        this.#rewind(frame);
      }
      nativeClose(maps);
      return latch ? snapshot() : maps;
    } catch (cause) {
      if (!modalReturned) {
        if (console?.visible) {
          stop();
          if (cause !== retireBorrowedWait)
            consoleLine(cause instanceof Error ? cause.message : String(cause));
          sealConsole();
        }
        throw cause;
      }
      if (checkpointRetired() || cause === retireBorrowedWait) {
        if (projection && !checkpointRetired()) this.#returnBorrow(frame);
        this.#emit({ kind: 'timer-finished', consoleId: frame.id });
        return consoleResult!;
      }
      const error = this.#terminal(cause);
      this.#failFrame(frame, error);
      if (borrowedUnder) this.#failFrame(borrowedUnder.frame, error);
      this.#emit({ kind: 'failed', error: this.#cleanupFailure ?? error });
      return consoleResult!;
    } finally {
      try {
        evaluators?.close();
      } finally {
        errorReader?.dispose();
        protectedRead?.dispose();
        boot?.close?.dispose();
        boot?.command.dispose();
        vm.dispose();
      }
    }
  }
}

/** Private XF310 invocation load on a host-admitted borrow. No public entry selects
 * this path. Key input and retained edit actions still belong to their own stages. */
export async function loadBorrowedAggregateInvocation(
  tx: ApplicationTransactionCoordinator<DatabaseSync>,
  owner: TransactionOwner,
  functionId: string,
  key: RecordValues,
  parameters: ScriptParameters,
  options: Readonly<{
    transfer?: MapTransfer;
    onStatus?: (text: string) => void;
  }> = {},
) {
  const diagnostics: string[] = [];
  let closing = false;
  let rules: RuleExecution | undefined;
  let projection: RegisteredOfferProjection | undefined;
  const close = new OwnerClose(
    'XF310',
    () => {
      closing = true;
    },
    { coordinator: tx, owner },
  );
  try {
    const { sessionId, definitionRevision, definitionId } = tx.session;
    const { db, document } = tx.manual(owner, (view) => {
      const bound = runtimeApplication(view);
      if (
        !view.isTransaction ||
        runtimeSession(view).id !== sessionId ||
        bound.revision !== definitionRevision ||
        bound.document.id !== definitionId ||
        !bound.document.functions.some((fn) => fn.id === functionId && fn.type === 'XF310')
      )
        throw new Error('Invalid borrowed XF310 load binding.');
      authorizeConnection(view);
      return { db: view, document: bound.document };
    });
    const assertView = () =>
      tx.manual(owner, (view) => {
        // The unported connection-switch path cannot run a phase on a stale view.
        if (view !== db || !view.isOpen || !view.isTransaction)
          throw new Error('XF310 load lost its bound view.');
        authorizeConnection(view);
      });
    projection = new RegisteredOfferProjection(tx, owner, document);
    rules = new RuleExecution(
      db,
      document,
      functionId,
      parameters,
      options.transfer,
      { put: { RETURN_CODE: '21' }, remove: [] },
      { main: close },
      projection,
    );
    rules.onGeneratedReadFailure = (message) => diagnostics.push(message);
    rules.onEvaluatorStatementDiagnostic = (message) =>
      diagnostics.push(boundedConsoleText(message).text);
    await rules.enableAsync(
      async (input) => {
        if (input.action !== 'status')
          throw terminalHostError(new Error('Unported XF310 load control: ' + input.action));
        try {
          assertView();
          options.onStatus?.(String(input.args[0] ?? ''));
          assertView();
        } catch (error) {
          throw terminalHostError(error);
        }
        return null;
      },
      undefined,
      undefined,
      () => {
        assertView();
        // XF310:1086–1092 sets the flag without settling or stopping the
        // current helper; the guest adapter sets 21 in the live Map on return.
        closing = true;
      },
    );
    assertView();
    const result = await loadBorrowedAggregateAsync(db, rules, functionId, key, {
      isClosing: () => closing,
      onFault: (error) => {
        diagnostics.push(error.message);
        assertView();
        const rewound = tx.rewind(owner);
        if (rewound.kind !== 'rewound')
          throw terminalHostError(
            rewound.kind === 'terminal' && rewound.fault.kind === 'failed'
              ? rewound.fault.cause
              : new Error('XF310 load could not rewind the Session.'),
          );
        assertView();
        rules!.signalOwnerClose(close, { origin: 'native-catch', error });
      },
    });
    assertView();
    if (result.kind !== 'loaded') {
      const maps = rules.snapshotMaps(
        true,
        result.kind === 'not-found' ? { RETURN_CODE: '01' } : undefined,
      );
      validateReturnMap(maps.returnMap, functionId);
      return {
        kind: 'closed',
        ...maps,
        normalErrorReturn: maps.returnMap.RETURN_CODE === '99',
        diagnostics,
      } as const;
    }
    return { ...result, diagnostics } as const;
  } catch (cause) {
    const error = terminalHostError(cause);
    if (tx.activeEpoch(owner)) tx.failOwner(owner, { kind: 'failed', cause: error });
    throw error;
  } finally {
    try {
      projection?.close();
    } finally {
      rules?.close();
    }
  }
}

type Boundary = {
  name: string;
  session: RuntimeSession;
  dirty: boolean;
  active: boolean;
  outputs: Set<string>;
  sqlCheckpoint?: number;
};

export type NativeFunctionCloseEvent = Readonly<{
  functionId: string;
  returnCode: unknown;
}>;
export type NativeFunctionCloseObserver = (event: NativeFunctionCloseEvent) => void;

/** One VM stack per invocation; a dialog suspends it without repeating previous side effects. */
export class ScriptExecution {
  activity?: ExecutionActivity;
  state: ExecutionState;
  private next = deferred<ExecutionState>();
  private pending?: ReturnType<typeof deferred<ExecutionReply>>;
  /** Server-owned wait policy, never inferred from a title or caller-supplied metadata. */
  private headerKeyInput?: ModelField[];
  private replies = new Map<string, { input: ExecutionReply; result: Promise<ExecutionState> }>();
  /** Keep each suspended console tick replayable until its frame finishes. */
  private pinnedReplies = new Map<string, string>();
  private activeConsoleStep?: string;
  private suspendedConsoles: SuspendedConsole[] = [];
  /** Host-only identities for currently active calls; never included in the wire state. */
  private readonly activeFunctionFrames: ExecutionFrame[] = [];
  authorizationFrames() {
    return this.activeFunctionFrames.map((frame) => ({ ...frame }));
  }
  private stateSequence = 0;
  private stopped = false;
  private cleanupFailure?: Error;
  /** Whole-transaction loss is fatal to every frame sharing this connection. */
  private transactionFailure?: Error;
  private terminalHostFailure?: Error;
  private readonly statementTurn;
  private releaseStatementLog?: () => void;
  /** Native catches show an error independently of their returned Map99. */
  private readonly exceptionDiagnostics = new Set<string>();
  private assertTransactionOwner() {
    if (this.transactionFailure) throw this.transactionFailure;
  }
  private loseTransaction(cause?: unknown) {
    this.transactionFailure ??= terminalHostError(
      new Error(
        '取引が失われたため処理を終了しました。' + (cause instanceof Error ? cause.message : ''),
        { cause },
      ),
    );
    // Guest code can catch a COMMIT exception. Retire SQL immediately so a
    // subsequent operator cannot autocommit outside the lost frame stack.
    try {
      closeDatabase(this.db);
    } catch (error) {
      this.cleanupFailure = new AggregateError([error], 'Lost transaction disposal failed.');
    }
    return this.transactionFailure;
  }
  /** Host-only drain evidence; terminal UI state alone is not disposal proof. */
  get disposalFailure() {
    return this.cleanupFailure;
  }
  private cancelWaiters = new Set<(error: Error) => void>();
  private outputAbort = new AbortController();
  /** Do not retain a transaction while an asynchronous output adapter is stalled. */
  private async cancellable<T>(work: Promise<T>): Promise<T> {
    let interrupt!: (error: Error) => void;
    const cancelled = new Promise<never>((_resolve, reject) => {
      interrupt = reject;
    });
    this.cancelWaiters.add(interrupt);
    try {
      if (this.stopped) throw new Error('処理を中止しました。');
      return await Promise.race([work, cancelled]);
    } finally {
      this.cancelWaiters.delete(interrupt);
    }
  }
  private dirty = false;
  private consoleProcessOmitted = 0;
  /** Keep bounded omission accounting after a nested console returns to its parent. */
  private retainedConsoleRecord = false;
  /** A generation cannot be reused by sequential timer children in one owner. */
  private timerGeneration = -1;
  /** Only an active console's XF000.callFunction can request its automatic close. */
  private consoleDepth?: number;
  private consoleRouted = false;
  private consoleReturnToMenu = false;
  private operations = 0;
  private failedChild = false;
  /** XF000.callFunction's normal 99 marks that caller's close code, not an exception/commit poison. */
  private normalCallErrors = new Set<number>();
  private checkpoint: RuntimeSession;
  /** Tracks explicit shared commit/rollback while a nested timer tick is active. */
  private sessionCheckpointRevision = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private offered = new Map<string, AppRecord>();
  /** Private VM references never cross the browser boundary with an offered row. */
  private offeredNativeColumns = new WeakMap<AppRecord, MapTransferRoots>();
  private offeredOrder = new Map<string, number>();
  private selectionQuery = '';
  private selectionPage?: ReturnType<typeof applicationList>;
  /** XF100 count=0 reads all source rows once; browser pagination slices this retained result. */
  private selectionAllPage?: ReturnType<typeof applicationList>;
  private selectionAllRefresh?: string;
  private selectionLastQuery?: Parameters<typeof applicationList>[2];
  private selectionFilterDraft?: RecordValues;
  private selectionReadCount = 0;
  private selectionReadKey = '';
  private selectionReadSnapshot = new ListReadSnapshot();
  private selectionRules?: RuleExecution;
  private selectionContract?: {
    parameters: ScriptParameters;
    returned: ScriptParameters;
    initialReturn?: InitialReturnEdits;
    message?: string;
    graph?: MapTransfer;
  };
  private suppressAutoOnNextRead = false;
  private graphOwner?: RuleExecution;
  private recordFrame?: RecordInvocation;
  private headerFrame?: HeaderInvocation;
  private batchFrame?: BatchNavigation;
  private releaseHostAccess = () => {};
  private outputs = new Map<
    string,
    {
      id: string;
      name: string;
      mime: 'application/pdf' | 'application/octet-stream';
      bytes: Uint8Array;
      reportFunction?: { id: string; name: string };
      warnings?: string[];
    }
  >();
  /** A shared rollback preserves only outputs included in a real commit, not a frame rebase. */
  private outputCheckpoint = new Set<string>();
  releaseOutputs() {
    this.outputs.clear();
  }

  /** Never expose bytes from a waiting, failed or cancelled invocation. No local temp files. */
  output(id: string) {
    this.authorize?.('output');
    const output = this.outputs.get(id);
    if (
      this.state.status !== 'completed' ||
      !this.state.outputs?.some((item) => item.id === id) ||
      !output
    )
      throw new StorageError('出力ファイルが見つかりません。', 404);
    return output;
  }
  private boundaries: Boundary[] = [];
  private previewDepth = 0;
  private reportPreviewGeneration = 0;
  private removalCheckpointPreview?: Boundary;
  private aggregateParked = false;
  /** Runtime requests may use another connection only during a clean top-level aggregate wait. */
  get runtimeIdleAggregate() {
    return this.aggregateParked && this.state.pending?.dialog.kind === 'aggregate';
  }
  private parkAggregate(depth: number) {
    if (depth || this.dirty || TableEvaluators.inOperation(this.db)) return;
    // No uncommitted business writes exist. Release read/writer locks while retaining
    // the VM and immutable revisions, then recreate empty savepoint boundaries.
    endTransaction(this.db, false);
    this.db.exec('BEGIN');
    // Parking is not a shared checkpoint: pending session effects still belong
    // to the original frame cancellation boundary, even without SQL writes.
    this.rebaseBoundaries(false);
    this.aggregateParked = true;
  }

  private boundary(): Boundary {
    this.assertTransactionOwner();
    if (!this.db.isOpen || !this.db.isTransaction) throw this.loseTransaction();
    const boundary = {
      name: 'frame_' + randomUUID().replaceAll('-', ''),
      session: structuredClone(this.session),
      dirty: this.dirty,
      active: true,
      outputs: new Set(this.outputs.keys()),
    };
    this.db.exec('SAVEPOINT ' + boundary.name);
    this.boundaries.push(boundary);
    return boundary;
  }

  private endBoundary(boundary: Boundary, rollback = false) {
    if (!boundary.active) return;
    if (this.boundaries.at(-1) !== boundary) throw new Error('取引の復帰順序が不正です。');
    // Skipping a lost savepoint alone would leave a reusable parent whose next
    // SAVEPOINT/RELEASE could become an implicit COMMIT. Retire the whole owner.
    if (!this.db.isOpen || !this.db.isTransaction) this.loseTransaction();
    if (!rollback) this.assertTransactionOwner();
    if (!this.transactionFailure)
      this.db.exec(
        (rollback ? 'ROLLBACK TO ' + boundary.name + '; ' : '') + 'RELEASE ' + boundary.name,
      );
    boundary.active = false;
    this.boundaries.pop();
    if (rollback) {
      for (const id of this.outputs.keys()) if (!boundary.outputs.has(id)) this.outputs.delete(id);
      if (!this.transactionFailure) recoverNumbering(this.db);
      restoreRuntimeSession(this.session, boundary.session);
      this.dirty = boundary.dirty;
    }
  }

  private rebaseBoundaries(checkpoint = true) {
    this.assertTransactionOwner();
    let sqlCheckpoint: number | undefined;
    for (const boundary of this.boundaries) {
      if (checkpoint) {
        boundary.session = structuredClone(this.session);
        boundary.dirty = this.dirty;
        boundary.outputs = new Set(this.outputs.keys());
        if (boundary.sqlCheckpoint !== undefined)
          boundary.sqlCheckpoint = sqlCheckpoint ??= aggregateSqlChanges(this.db);
      }
      this.db.exec('SAVEPOINT ' + boundary.name);
    }
  }

  private rollback() {
    this.assertTransactionOwner();
    if (TableEvaluators.inOperation(this.db))
      throw new Error('TableEvaluatorの更新ルール内では取引の確定・取消はできません。');
    if (this.previewDepth) throw new Error('入力確認中は共有取引を取り消せません。');
    assertTransactionCheckpointAllowed(this.db);
    endTransaction(this.db, false);
    // Ordinary99 PDFs are pending frame effects even without SQL writes or an
    // Evaluator journal entry. Discard them before rebasing cancellation boundaries;
    // otherwise a recoverable child error would promote them to durable outputs.
    for (const id of this.outputs.keys())
      if (!this.outputCheckpoint.has(id)) this.outputs.delete(id);
    this.dirty = false;
    this.resetSession();
    this.sessionCheckpointRevision++;
    this.db.exec('BEGIN IMMEDIATE');
    this.rebaseBoundaries();
  }

  private rowKey(key: AppRecord['key']) {
    return JSON.stringify(Object.entries(key).sort(([a], [b]) => a.localeCompare(b)));
  }

  private pruneSelectionOffers(functionId: string) {
    for (const [key, offer] of this.offered)
      if (currentApplicationRevision(this.db, functionId, offer.key) !== offer.revision) {
        this.offered.delete(key);
        this.offeredOrder.delete(key);
      }
  }

  private postVetoRefusal(action: string) {
    return terminalHostError(
      new StorageError(
        `Web では XF310 の見出し削除が拒否された後の終了待ち状態で ${action} は実行できません。未確定の変更を取り消します。`,
        422,
      ),
    );
  }

  private refusePostVetoAction(action: string, reply?: ExecutionReply) {
    const failure = this.postVetoRefusal(action);
    this.rememberHostFailure(failure);
    const waiter = this.pending!;
    this.pending = undefined;
    this.next = deferred<ExecutionState>();
    const result = this.next.promise;
    this.state = {
      ...this.state,
      status: 'running',
      pending: undefined,
      sequence: ++this.stateSequence,
    };
    if (reply) this.replies.set(reply.stepId, { input: structuredClone(reply), result });
    waiter.reject(failure);
    return { failure, result };
  }

  outputExcel(input: ExcelOutputInput) {
    this.authorize?.('output');
    const pending = this.state.pending;
    if (
      this.stopped ||
      this.state.status !== 'waiting' ||
      !pending ||
      pending.stepId !== input.stepId
    )
      throw new StorageError('この出力要求は終了しています。', 409);
    if (pending.dialog.kind === 'aggregate' && pending.dialog.closingAfterDeleteVeto)
      throw this.refusePostVetoAction('OUTPUT').failure;
    const output = applicationExcelOutput(
      this.document,
      pending.dialog.kind === 'header' && this.headerFrame
        ? { ...pending.dialog, page: this.headerFrame.outputPage() }
        : pending.dialog.kind === 'batch' && pending.dialog.stage === 'main'
          ? { ...pending.dialog, page: this.selectionAllPage ?? this.selectionPage }
          : pending.dialog,
      input,
      pending.dialog.kind === 'selection'
        ? (this.selectionAllPage ?? this.selectionPage)
        : undefined,
      (reference, folder) => resolveOutputAsset(this.db, reference, folder),
    );
    // Publish diagnostics only after the complete workbook succeeds. Keep the
    // warning in the run as well as the download response/active-modal notice.
    for (const message of output.warnings)
      if (!this.state.logs.includes(message)) this.appendLog(message);
    return output;
  }

  query(stepId: string, query: Parameters<typeof applicationList>[2]) {
    this.guard();
    const pending = this.state.pending;
    if (!pending || pending.stepId !== stepId || pending.dialog.kind !== 'selection')
      throw new StorageError('この検索要求は終了しています。', 409);
    try {
      return this.querySelectionSync(pending.dialog, query, stepId);
    } catch (error) {
      // /query is synchronous, but the suspended invocation owns terminal read
      // failures. Reject its waiter so the same frame unwinds as async reads.
      if (error instanceof SelectionReadError || isTerminalHostError(error)) {
        this.rememberHostFailure(error);
        const waiter = this.pending;
        this.pending = undefined;
        // The previous offer already resolved its notification. Fatal synchronous
        // reads must publish through a fresh waiter, just like an async reply.
        this.next = deferred<ExecutionState>();
        this.state = {
          ...this.state,
          status: 'running',
          pending: undefined,
          sequence: ++this.stateSequence,
        };
        waiter?.reject(error);
        // The marker is private owner control, not a new HTTP error category.
        // Preserve an already-safe StorageError's status/field and scoped server
        // redaction; native/unclassified exceptions keep the generic response.
        if (error instanceof SelectionReadError && error.cause instanceof StorageError)
          throw error.cause;
      }
      throw error;
    }
  }

  private querySelectionSync(
    dialog: Extract<ScriptDialog, { kind: 'selection' }>,
    query: Parameters<typeof applicationList>[2],
    stepId?: string,
  ) {
    const steps = this.selectionQuerySteps(dialog, query, stepId);
    let step = steps.next();
    while (!step.done) {
      const read = step.value;
      try {
        read.rules.enableSyncControl(
          (input) => {
            if (input.action === 'commit') this.commit();
            else if (input.action === 'rollback') this.rollback();
            else if (input.action === 'cancel') {
              if (input.args[0]) this.appendLog(String(input.args[0]));
            } else
              throw terminalHostError(
                new Error('この実行場面で未対応のInstance APIです: ' + input.action),
              );
            return null;
          },
          () => this.markWrite(),
        );
        step = steps.next(applicationList(this.db, read.functionId, read.query, read.rules, true));
      } catch (error) {
        step = steps.throw(error);
      }
    }
    return step.value;
  }

  private *selectionQuerySteps(
    selectionDialog: Extract<ScriptDialog, { kind: 'selection' }>,
    query: Parameters<typeof applicationList>[2],
    stepId?: string,
  ): Generator<
    { functionId: string; query: Parameters<typeof applicationList>[2]; rules: RuleExecution },
    ReturnType<typeof applicationList>,
    ReturnType<typeof applicationList>
  > {
    const commits = this.state.commits;
    const changes = () =>
      Number(this.db.prepare('SELECT total_changes() AS n').get()!.n) - numberingChanges(this.db);
    const before = changes();
    const multiple =
      !selectionDialog.referenceId &&
      (this.document.functions.find((fn) => fn.id === selectionDialog.functionId)?.type ===
        'XF110' ||
        xf100SelectionMode(
          this.document.functions.find((fn) => fn.id === selectionDialog.functionId)!,
        ) === 'multiple');
    const queryKey = JSON.stringify([
      query.search ?? '',
      query.filters ?? '',
      query.sort ?? '',
      query.direction ?? 'asc',
      query.reverseOrder ?? false,
      query.refresh ?? null,
      query.remember ?? false,
    ]);
    if (
      (query.readAll === true || query.readAll === 'true') &&
      this.selectionAllPage?.pagedRead &&
      this.selectionPage?.hasMore &&
      this.selectionReadKey === queryKey
    ) {
      query = { ...query, more: true, offset: this.selectionReadCount };
    }
    const continuation = query.more === true && !selectionDialog.referenceId;
    // Identical requests are redraw/retry, not another source block. A new refresh
    // token still starts a new search even when all other conditions match.
    if (this.selectionPage && isDeepStrictEqual(query, this.selectionLastQuery)) {
      this.selectionFilterDraft = selectionDialog.filterDraft = undefined;
      return this.selectionPage;
    }
    if (continuation) {
      if (
        !this.selectionPage ||
        this.selectionReadKey !== queryKey ||
        query.offset !== this.selectionReadCount ||
        !this.selectionPage.hasMore
      )
        throw new StorageError('続きの読取位置が変わりました。再検索してください。', 409);
    }
    // A decline is a decision on the current read-more offer, never a new search.
    // Check it before full-list pagination or the ordinary query path can read at a stale offset.
    if (query.more === false && !selectionDialog.referenceId) {
      if (
        !this.selectionPage?.hasMore ||
        this.selectionReadKey !== queryKey ||
        query.offset !== this.selectionReadCount
      )
        throw new StorageError('続きの読取位置が変わりました。再検索してください。', 409);
      const page = {
        ...this.selectionPage,
        hasMore: this.selectionPage.pagedRead ? this.selectionPage.hasMore : false,
      };
      this.selectionPage = page;
      this.selectionLastQuery = query;
      selectionDialog.page = page;
      selectionDialog.lastQuery = query;
      this.selectionFilterDraft = selectionDialog.filterDraft = undefined;
      if (stepId) this.autoProcessSingleRow(stepId, selectionDialog, page);
      return page;
    }
    if (
      !continuation &&
      this.selectionAllPage &&
      this.selectionReadKey === queryKey &&
      this.selectionAllRefresh === query.refresh
    ) {
      const offset = query.offset ?? 0;
      if (
        this.selectionAllPage.pagedRead &&
        this.selectionAllPage.hasMore &&
        offset > 0 &&
        offset >= this.selectionAllPage.records.length
      )
        throw new StorageError('未読のページです。次のページまたは全件読取を選んでください。', 409);
      const page = {
        ...this.selectionAllPage,
        records: this.selectionAllPage.records.slice(offset, offset + 50),
        offset,
        limit: 50,
      };
      if (!multiple) {
        this.offered.clear();
        this.offeredOrder.clear();
      } else this.pruneSelectionOffers(selectionDialog.functionId);
      for (const [index, row] of page.records.entries()) {
        const key = this.rowKey(row.key);
        if (
          currentApplicationRevision(this.db, selectionDialog.functionId, row.key) !== row.revision
        )
          continue;
        const offer = structuredClone(row);
        this.offeredNativeColumns.set(
          offer,
          this.selectionRules?.nativeColumnObjects(row.values) ?? {},
        );
        this.offered.set(key, offer);
        this.offeredOrder.set(key, offset + index);
      }
      selectionDialog.page = page;
      selectionDialog.lastQuery = query;
      this.selectionPage = page;
      this.selectionLastQuery = query;
      this.selectionFilterDraft = selectionDialog.filterDraft = undefined;
      return page;
    }
    if ((!multiple && !continuation) || this.selectionQuery !== queryKey) {
      this.offered.clear();
      this.offeredOrder.clear();
      // No old offer can resolve a private native column now. A continuation
      // keeps its prior offers/roots; published Map aliases are never retired.
      this.selectionRules?.releasePrivateListColumns();
    }
    this.selectionQuery = queryKey;
    if (!continuation) this.selectionReadSnapshot.clear();
    // A new search resets row scopes, not the XF100 invocation. Keep its VM, variants,
    // compiled scripts and globals until the selection function actually returns.
    const freshRules =
      !selectionDialog.referenceId && !this.selectionRules
        ? new RuleExecution(
            this.db,
            this.document,
            selectionDialog.functionId,
            this.selectionContract?.parameters,
            this.selectionContract?.graph,
            this.selectionContract?.initialReturn,
          )
        : undefined;
    const boundary = this.boundary();
    if (freshRules) {
      freshRules.onGeneratedReadFailure = (message) => this.appendLog(message);
      this.selectionRules = freshRules;
    }
    try {
      const read = selectionDialog.referenceId
        ? {
            ...referenceOptions(
              this.db,
              selectionDialog.functionId,
              selectionDialog.referenceId,
              query.search ?? '',
              Number(query.offset ?? 0),
            ),
            limit: 50,
          }
        : yield {
            functionId: selectionDialog.functionId,
            query: {
              ...query,
              parameters: JSON.stringify(selectionDialog.parameters),
              readSnapshot: this.selectionReadSnapshot,
              initialFilters: selectionDialog.metadata?.filterDefaults,
              pagedRead:
                ['XF100', 'XF110'].includes(
                  this.document.functions.find((fn) => fn.id === selectionDialog.functionId)
                    ?.type ?? '',
                ) &&
                Number(
                  this.document.functions.find((fn) => fn.id === selectionDialog.functionId)
                    ?.attributes.InitialReadCount ?? 0,
                ) === 0,
            },
            rules: this.selectionRules!,
          };
      const previousRows =
        continuation && read.pagedRead
          ? (this.selectionAllPage?.records ?? this.selectionPage?.records ?? [])
          : [];
      const pagedRows = read.pagedRead
        ? orderApplicationRows(
            this.db,
            selectionDialog.functionId,
            {
              ...query,
              parameters: JSON.stringify(selectionDialog.parameters),
              initialFilters: selectionDialog.metadata?.filterDefaults,
            },
            [...previousRows, ...read.records],
            true,
          )
        : [];
      const all = read.pagedRead
        ? {
            ...read,
            records: pagedRows,
            loadedCount: pagedRows.length,
            total: read.hasMore ? read.total : pagedRows.length,
            readCount: (continuation ? this.selectionReadCount : 0) + (read.readCount ?? 0),
            offset: 0,
          }
        : !selectionDialog.referenceId && read.readCount !== undefined && read.hasMore === undefined
          ? read
          : undefined;
      const displayOffset =
        read.pagedRead && continuation && query.readAll !== true && query.readAll !== 'true'
          ? Math.min(
              previousRows.length,
              Math.max(
                0,
                Math.floor((pagedRows.length - 1) / DEFAULT_LIST_PAGE_SIZE) *
                  DEFAULT_LIST_PAGE_SIZE,
              ),
            )
          : 0;
      const page = all
        ? {
            ...all,
            records: all.records.slice(displayOffset, displayOffset + 50),
            offset: displayOffset,
            limit: 50,
          }
        : read;
      const combined =
        continuation && !read.pagedRead
          ? {
              ...page,
              records: orderApplicationRows(
                this.db,
                selectionDialog.functionId,
                { ...query, parameters: JSON.stringify(selectionDialog.parameters) },
                [...this.selectionPage!.records, ...page.records],
              ),
              offset: 0,
              readCount: this.selectionReadCount + (page.readCount ?? page.records.length),
            }
          : page;
      // A later read rule may write an earlier row. Keep it visible in the accumulated
      // listing, but do not offer its stale revision for selection without a fresh read.
      const readWrote = changes() !== before;
      if (readWrote || continuation) this.pruneSelectionOffers(selectionDialog.functionId);
      if (
        selectionDialog.referenceId &&
        this.offered.size +
          page.records.filter((row) => !this.offered.has(this.rowKey(row.key))).length >
          1000
      )
        throw new StorageError('候補が1000件を超えています。検索条件を絞り込んでください。', 422);
      // Distinguish fresh read snapshots from older rows moved into this display
      // slice by computed sorting. Preserve existing fresh-row/auto-CALL behavior.
      const freshKeys = new Set(read.records.map((row) => this.rowKey(row.key)));
      if (read.pagedRead && !multiple) {
        this.offered.clear();
        this.offeredOrder.clear();
      }
      if (read.pagedRead && all)
        for (const [index, row] of all.records.entries()) {
          const key = this.rowKey(row.key);
          if (this.offered.has(key)) this.offeredOrder.set(key, index);
        }
      for (const [index, row] of combined.records.entries()) {
        const key = this.rowKey(row.key);
        // Global computed sorting can interleave new rows before old rows. A later
        // block's writes invalidate old offers whose storage revision changed. Check
        // every retained row on every block, including blocks without writes, so an
        // invalidated offer cannot revive in a later continuation.
        if (
          (continuation || readWrote) &&
          !freshKeys.has(key) &&
          currentApplicationRevision(this.db, selectionDialog.functionId, row.key) !== row.revision
        )
          continue;
        const offer = structuredClone(row);
        this.offeredNativeColumns.set(
          offer,
          this.selectionRules?.nativeColumnObjects(row.values) ?? {},
        );
        this.offered.set(key, offer);
        this.offeredOrder.set(key, combined.offset + index);
      }
      const rules = this.selectionRules ?? freshRules;
      if (this.selectionContract && rules) {
        const batchMaps =
          this.batchFrame?.fn.id === selectionDialog.functionId ? rules.snapshotMaps() : undefined;
        const parameters = batchMaps?.parameters ?? rules.parameterMap();
        const returned = batchMaps?.returnMap ?? rules.returnMap();
        // XF100's nonempty-list path consumes from BOTH maps; zero rows consume neither.
        if (
          combined.records.length > 0 &&
          this.document.functions.find((fn) => fn.id === selectionDialog.functionId)?.type ===
            'XF100'
        ) {
          const message = consumeInitialMessage(parameters, false);
          if (message !== undefined) {
            delete returned.INITIAL_MESSAGE;
            rules.removeMapKeys('parmMap', ['INITIAL_MESSAGE']);
            rules.removeMapKeys('returnMap', ['INITIAL_MESSAGE']);
            this.selectionContract.message = message;
            selectionDialog.message = message;
          }
        }
        this.selectionContract.parameters = parameters;
        this.selectionContract.returned = returned;
        this.selectionContract.graph = batchMaps?.graph ?? rules.mapGraph();
      }
      this.endBoundary(boundary);
      if (!selectionDialog.referenceId) this.graphOwner = this.selectionRules;
      if (changes() !== before && this.state.commits === commits) this.markWrite();
      // A GET of the suspended run must not re-execute read rules just to redraw the last page.
      selectionDialog.page = combined;
      selectionDialog.lastQuery = query;
      this.selectionPage = combined;
      this.selectionLastQuery = query;
      this.selectionFilterDraft = selectionDialog.filterDraft = undefined;
      this.selectionAllPage = all;
      this.selectionAllRefresh = all ? query.refresh : undefined;
      this.selectionReadCount = combined.readCount ?? page.records.length;
      this.selectionReadKey = queryKey;
      if (stepId && !combined.hasMore) this.autoProcessSingleRow(stepId, selectionDialog, combined);
      return combined;
    } catch (error) {
      this.endBoundary(boundary, true);
      if (error instanceof SelectionInitialMessageError) {
        const rules = this.selectionRules;
        if (rules && this.selectionContract) {
          const recovery = this.boundary();
          const endPreview = beginTransactionPreview(this.db);
          this.previewDepth++;
          try {
            const snapshot = rules.snapshotMaps();
            this.selectionContract.parameters = snapshot.parameters;
            this.selectionContract.returned = snapshot.returnMap;
            this.selectionContract.graph = snapshot.graph;
          } catch (captureError) {
            this.closeSelectionRules();
            throw terminalHostError(captureError);
          } finally {
            this.previewDepth--;
            endPreview();
            this.endBoundary(recovery, true);
          }
        }
        this.selectionPage = this.selectionAllPage = selectionDialog.page = undefined;
        this.selectionLastQuery = selectionDialog.lastQuery = undefined;
        this.selectionReadCount = 0;
        this.offered.clear();
        this.offeredOrder.clear();
        this.selectionReadSnapshot.clear();
        recoverNumbering(this.db);
        throw error;
      }
      const fatal = error instanceof RuleScriptError || !(error instanceof StorageError);
      let snapshot: SelectionReadError['snapshot'];
      try {
        const rules = this.selectionRules;
        if (
          fatal &&
          rules &&
          !selectionDialog.referenceId &&
          !this.stopped &&
          !this.terminalHostFailure &&
          !isTerminalHostError(error) &&
          !(error instanceof RuleVMError) &&
          (this.document.functions.find((fn) => fn.id === selectionDialog.functionId)?.type ===
            'XF100' ||
            this.batchFrame?.fn.id === selectionDialog.functionId)
        ) {
          // Snapshot the live Map before retiring the poisoned VM. Even an accessor
          // cannot checkpoint while the failed read is being unwound.
          const recovery = this.boundary();
          const endPreview = beginTransactionPreview(this.db);
          this.previewDepth++;
          try {
            if (this.batchFrame?.fn.id === selectionDialog.functionId) {
              // XF110 reports the read exception separately from its business Map.
              snapshot = rules.snapshotMaps(false, { RETURN_CODE: '99' });
            } else {
              rules.setReportReturnCode('99');
              snapshot = rules.finalizeReportReturn();
            }
          } catch (captureError) {
            throw terminalHostError(captureError);
          } finally {
            this.previewDepth--;
            endPreview();
            this.endBoundary(recovery, true);
          }
        }
      } finally {
        if (continuation) {
          this.selectionPage = undefined;
          this.selectionReadCount = 0;
          this.offered.clear();
          selectionDialog.page = undefined;
        }
        this.closeSelectionRules();
      }
      recoverNumbering(this.db);
      if (fatal && !isTerminalHostError(error) && !(error instanceof RuleVMError))
        throw new SelectionReadError(error, snapshot);
      throw error;
    }
  }

  private async querySelection(
    dialog: Extract<ScriptDialog, { kind: 'selection' }>,
    query: Parameters<typeof applicationList>[2],
    depth: number,
  ) {
    // Legacy /query clients may already own a synchronous VM. Continue that VM;
    // it cannot be upgraded/recreated without losing read-rule globals and variants.
    if (this.selectionRules && !this.selectionRules.interactive)
      return this.querySelectionSync(dialog, query);
    const steps = this.selectionQuerySteps(dialog, query);
    let step = steps.next();
    while (!step.done) {
      const read = step.value;
      try {
        if (!read.rules.interactive) {
          await read.rules.enableAsync(
            (input) => {
              const frame = this.batchFrame;
              if (input.action === 'cancel') {
                // XF100 changes its Map only; XF110 also closes the active frame.
                // The guest owns01 and any subsequent script/child override.
                if (frame?.fn.id === dialog.functionId)
                  frame.close = { message: String(input.args[0] ?? '') };
                else if (input.args[0]) this.appendLog(String(input.args[0]));
                return Promise.resolve(null);
              }
              return this.control(input, depth, dialog.functionId);
            },
            () => this.markWrite(),
          );
        }
        step = steps.next(
          await applicationListAsync(this.db, read.functionId, read.query, read.rules, true),
        );
      } catch (error) {
        step = steps.throw(error);
      }
    }
    return step.value;
  }

  private selectionState() {
    return {
      offered: this.offered,
      offeredOrder: this.offeredOrder,
      selectionQuery: this.selectionQuery,
      selectionRules: this.selectionRules,
      selectionContract: this.selectionContract,
      graphOwner: this.graphOwner,
      selectionPage: this.selectionPage,
      selectionAllPage: this.selectionAllPage,
      selectionAllRefresh: this.selectionAllRefresh,
      selectionLastQuery: this.selectionLastQuery,
      selectionFilterDraft: this.selectionFilterDraft,
      selectionReadCount: this.selectionReadCount,
      selectionReadKey: this.selectionReadKey,
      selectionReadSnapshot: this.selectionReadSnapshot,
      suppressAutoOnNextRead: this.suppressAutoOnNextRead,
    };
  }

  private resetSelection() {
    this.offered = new Map();
    this.offeredOrder = new Map();
    this.selectionQuery = '';
    this.selectionRules = undefined;
    this.selectionContract = undefined;
    this.graphOwner = undefined;
    this.selectionPage = undefined;
    this.selectionAllPage = undefined;
    this.selectionAllRefresh = undefined;
    this.selectionLastQuery = undefined;
    this.selectionFilterDraft = undefined;
    this.selectionReadCount = 0;
    this.selectionReadKey = '';
    // A nested invocation suspends the parent's snapshot rather than releasing it.
    this.selectionReadSnapshot = new ListReadSnapshot();
    this.suppressAutoOnNextRead = false;
  }

  private closeSelectionRules() {
    this.selectionReadSnapshot.clear();
    if (this.graphOwner === this.selectionRules) this.graphOwner = undefined;
    this.selectionRules?.close();
    this.selectionRules = undefined;
  }

  private autoProcessSingleRow(
    stepId: string,
    dialog: Extract<ScriptDialog, { kind: 'selection' }>,
    page: ReturnType<typeof applicationList>,
  ) {
    const fn = this.document.functions.find((item) => item.id === dialog.functionId);
    if (this.suppressAutoOnNextRead) {
      this.suppressAutoOnNextRead = false;
      return;
    }
    if (
      fn?.attributes.ProcessRowIfOnlyOne !== 'T' ||
      xf100SelectionMode(fn) === 'none' ||
      dialog.referenceId ||
      page.records.length !== 1
    )
      return;
    const row = page.records[0]!;
    if (xf100SelectionMode(fn) === 'multiple') {
      dialog.selected = [{ key: row.key, revision: row.revision }];
      return;
    }
    // Consume the offered step once on the server, never in a React render or reload.
    void this.reply({
      stepId,
      cancel: false,
      values: {},
      selection: { key: row.key, revision: row.revision },
    }).catch(() => undefined);
  }

  constructor(
    private db: DatabaseSync,
    private document: ModelDocument,
    private session: RuntimeSession,
    functionId: string,
    private parameters: ScriptParameters,
    private publishSession: (
      session: RuntimeSession,
      reason: 'commit' | 'close' | 'rollback',
    ) => void,
    private finish: () => void,
    private checkList = new CheckList(),
    private readPublishedSession?: () => RuntimeSession | undefined,
    private adoptPublishedSession?: (session: RuntimeSession) => void,
    /** Borrowed XF310 owner keeps its connection/retained VM after a child closes. */
    private keepDatabaseOpen = false,
    private reportAdapters: ReportAdapters = {},
    private readonly preparation?: ReturnType<typeof runtimePreparation>,
    private readonly timerClock: () => number = Date.now,
    private readonly timerLeaseMs: number = 300000,
    private readonly timerLimits: TimerExecutionLimits = {},
    /** Trusted host barrier, absent for owner/local executions. */
    private readonly authorizationHook?: (phase: ExecutionAuthorizationPhase) => void,
    private readonly frames?: ExecutionFrameObserver,
    private readonly nativeFunctionCloseObserver?: NativeFunctionCloseObserver,
    private readonly serviceTurn?: Xf000ServiceTurn,
    private readonly externalScript = false,
  ) {
    // ProjectStore supplies its immutable applied snapshot/plan. Standalone callers
    // keep the historical defensive clone, so their later edits cannot alter a run.
    this.document = preparation?.document ?? structuredClone(document);
    this.parameters = structuredClone(parameters);
    this.reportAdapters = { ...defaultReportAdapters, ...reportAdapters };
    this.state = {
      id: randomUUID(),
      functionId,
      status: 'running',
      sequence: 0,
      commits: 0,
      logs: [],
    };
    this.statementTurn = operatorStatementTurn(db);
    this.checkpoint = structuredClone(session);
    if (authorizationHook) bindTransactionGuard(db, () => this.authorize('commit'));
    bindSession(db, session, this.document, preparation);
  }

  private attachHostAccess() {
    this.releaseHostAccess = guardHostAccess(this.db, () => this.guard());
  }

  start(): Promise<ExecutionState> {
    if (this.statementTurn)
      this.releaseStatementLog = bindOperatorStatementLog(this.statementTurn, (entry) => {
        this.appendLog(formatStatementDiagnostic(entry));
        if (!this.state.console && !this.retainedConsoleRecord)
          while (this.state.logs.length > 200) this.deleteLog(0);
      });
    this.attachHostAccess();
    const result = this.next.promise;
    this.resetTimerExpiry();
    void this.run();
    return result;
  }

  private visibleState(): ExecutionState {
    const console = this.state.console;
    return {
      ...this.state,
      ...this.activity?.presentation(),
      sequence: this.stateSequence,
      ...(console?.schedule
        ? {
            console: {
              ...console,
              schedule: { ...console.schedule, serverNow: this.timerClock() },
            },
          }
        : {}),
    };
  }

  snapshot(): ExecutionState {
    return this.visibleState();
  }

  private readonly hostChoices = new Map<
    string,
    { step: string; path: string; validate: () => void }
  >();
  get hostActor() {
    return `${this.session.principalRole ?? 'local'}:${this.session.user?.ID ?? this.session.id}`;
  }
  rememberHostChoice(step: string, field: string, path: string, validate: () => void) {
    this.hostChoices.set(field, { step, path, validate });
  }

  /** Selection is auxiliary to a retained input, never a script replay/reply. */
  hostChooserField(stepId: string, key: string) {
    this.authorize?.('reply');
    this.guard();
    const pending = this.state.pending;
    if (
      this.state.status !== 'waiting' ||
      !pending ||
      pending.stepId !== stepId ||
      pending.dialog.kind !== 'input'
    )
      throw new StorageError('この入力要求は終了しています。', 409);
    const field = pending.dialog.fields.find((item) => item.key === key);
    if (!field?.chooser || field.type !== 'ALPHA' || !field.editable || field.area === -1)
      throw new StorageError('この項目ではホストを選択できません。', 422);
    return field.chooser;
  }

  nextState(): Promise<ExecutionState> {
    return this.state.status === 'running'
      ? this.next.promise
      : Promise.resolve(this.visibleState());
  }

  reply(input: ExecutionReply): Promise<ExecutionState> {
    // Replayed replies are still subject to the current authenticated identity.
    this.authorize?.('reply');
    const repeated = this.replies.get(input.stepId);
    if (repeated) {
      if (!isDeepStrictEqual(input, repeated.input))
        throw new StorageError('同じ入力IDで異なる内容は送信できません。', 409);
      return repeated.result;
    }
    const originalInput = input;
    const pending = this.state.pending;
    if (!pending || pending.stepId !== input.stepId || !this.pending)
      throw new StorageError('この入力要求は終了しています。', 409);
    const dialog = pending.dialog;
    // This execution-only restriction precedes request validation and draft
    // adoption. Reject the owner's waiter so even guest catch cannot commit.
    if (
      dialog.kind === 'aggregate' &&
      dialog.closingAfterDeleteVeto &&
      !(input.cancel && !input.action)
    ) {
      const action = input.action ?? 'save';
      const label = {
        save: 'UPDATE',
        check: 'CHECK',
        delete: 'DELETE',
        aggregateRowPrepare: 'ADD_ROW',
        aggregateRemove: 'REMOVE_ROW',
        aggregateOutput: 'OUTPUT',
        aggregateRow: Object.hasOwn(dialog.previews, input.row?.rowId ?? '') ? 'row BC' : 'ADD_ROW',
        aggregateAddition:
          input.aggregateAddition?.action === 'call' ? 'CALL_TO_ADD' : '候補行操作',
      };
      return this.refusePostVetoAction(label[action as keyof typeof label] ?? action, input).result;
    }
    // Already consumed replies above stay idempotent even after files change.
    // Fresh submission of an approved path rechecks its listed identity/grant.
    for (const [key, choice] of this.hostChoices) {
      if (!input.cancel && choice.step === input.stepId && input.values[key] === choice.path)
        choice.validate();
    }
    if (dialog.kind === 'timerConsole') {
      const schedule = this.state.console?.schedule;
      if (
        input.cancel ||
        Object.keys(input).some((key) => !['stepId', 'cancel', 'choice', 'values'].includes(key))
      )
        throw new StorageError('このコンソールでは実行できない操作です。', 422);
      if (!schedule) {
        if (
          ![0, 1, 4].includes(input.choice ?? -1) ||
          (input.choice === 0 && dialog.executed) ||
          Object.keys(input.values).length
        )
          throw new StorageError('このコンソールでは実行できない操作です。', 422);
      } else if (input.choice === 0) {
        const v = input.values;
        if (
          schedule.armed ||
          (schedule.runNow && this.state.console?.executed) ||
          typeof v.time !== 'string' ||
          v.time.length > 10000 ||
          typeof v.repeat !== 'boolean' ||
          typeof v.runNow !== 'boolean' ||
          typeof v.runOnOffDays !== 'boolean' ||
          Object.keys(v).some((key) => !['time', 'repeat', 'runNow', 'runOnOffDays'].includes(key))
        )
          throw new StorageError('実行条件を確認してください。', 422);
        if (!v.runNow) {
          try {
            this.timerTarget(v.time, v.repeat, v.runOnOffDays);
          } catch (error) {
            throw new StorageError(
              error instanceof Error ? error.message : 'タイマー時刻を確認してください。',
              422,
            );
          }
        }
      } else if (input.choice === 1 || input.choice === 4) {
        if (Object.keys(input.values).length) throw new StorageError('終了操作が不正です。', 422);
      } else if (input.choice === 2) {
        if (
          !schedule.armed ||
          input.values.generation !== schedule.generation ||
          input.values.target !== schedule.target ||
          Object.keys(input.values).some((key) => !['generation', 'target'].includes(key))
        )
          throw new StorageError('タイマーの世代または予定時刻が変更されています。', 409);
        if (this.timerClock() < schedule.target!)
          throw new StorageError('タイマーの予定時刻前です。', 409);
      } else if (input.choice === 3) {
        if (
          !schedule.armed ||
          input.values.generation !== schedule.generation ||
          Object.keys(input.values).some((key) => key !== 'generation')
        )
          throw new StorageError('タイマーは既に停止しています。', 409);
      } else throw new StorageError('このコンソールでは実行できない操作です。', 422);
    }
    if (
      !input.cancel &&
      input.action?.endsWith('Button') &&
      'buttons' in dialog &&
      dialog.buttons?.some(
        (button) =>
          button.id === input.source && ['OUTPUT', 'output'].includes(button.action ?? ''),
      )
    )
      throw new StorageError(
        'OUTPUTは /output/excel のファイル配送を使用してください。画面は保持されています。',
        422,
      );
    const values: ScriptParameters = Object.create(null);
    if (dialog.kind === 'timerConsole') Object.assign(values, input.values);
    if (dialog.kind === 'workspaceFile') {
      if (
        Object.keys(input).some((key) => !['stepId', 'cancel', 'values'].includes(key)) ||
        Object.keys(input.values).some((key) => key !== 'path') ||
        (input.cancel && Object.keys(input.values).length)
      )
        throw new StorageError('ファイル選択の返信が不正です。', 422);
      if (!input.cancel) values.path = acceptWorkspaceChoice(this.db, dialog, input.values.path);
    }
    if (dialog.kind === 'headerRead') {
      if (
        input.action ||
        input.source ||
        input.query ||
        input.selection ||
        input.selections ||
        input.checked ||
        Object.keys(input.values).some((key) => !['nextRow', 'countUnit'].includes(key))
      )
        throw new StorageError('追加読取の返信が不正です。', 422);
      if (!input.cancel) {
        if (![0, 1, 2].includes(input.choice ?? -1))
          throw new StorageError('追加読取の方法を選んでください。', 422);
        for (const [key, fallback] of [
          ['nextRow', dialog.nextRow],
          ['countUnit', dialog.countUnit],
        ] as const) {
          const value = input.values[key] ?? fallback;
          if (
            !/^[+-]?\d+$/.test(String(value)) ||
            Number(value) < -2147483648 ||
            Number(value) > 2147483647
          )
            throw new StorageError('追加読取には整数を指定してください。', 422);
          values[key] = String(value);
        }
        if (input.choice !== 1 && Number(values.nextRow) !== dialog.nextRow)
          throw new StorageError('続きの読取位置は変更できません。', 409);
      }
    }
    if (dialog.kind === 'checklist') {
      const offered = new Set(dialog.rows.map((row) => row.key));
      if (
        input.action !== undefined ||
        input.source !== undefined ||
        input.query !== undefined ||
        input.choice !== undefined ||
        input.selection !== undefined ||
        input.selections !== undefined ||
        Object.keys(input.values).length ||
        (!input.cancel && !input.checked) ||
        (input.checked &&
          (new Set(input.checked).size !== input.checked.length ||
            input.checked.some((key) => !offered.has(key))))
      )
        throw new StorageError('表示されたチェック項目を選び直してください。', 422);
    }
    const rowMode =
      dialog.kind === 'selection' && !dialog.referenceId
        ? xf100SelectionMode(this.document.functions.find((fn) => fn.id === dialog.functionId)!)
        : 'single';
    if (dialog.kind === 'option') {
      if (
        input.action !== undefined ||
        input.source !== undefined ||
        input.query !== undefined ||
        input.checked !== undefined ||
        input.selection !== undefined ||
        input.selections !== undefined ||
        Object.keys(input.values).length > 0
      )
        throw new StorageError('この選択肢画面では実行できない操作です。', 422);
      if (input.cancel && input.choice !== undefined)
        throw new StorageError('取消には選択番号を送信できません。', 422);
    }
    if (input.binaryInputs?.length && (dialog.kind !== 'record' || input.cancel))
      throw new StorageError('この画面ではバイナリ項目を変更できません。', 422);
    if (input.recordChoiceItems && (dialog.kind !== 'record' || input.cancel))
      throw new StorageError('この画面では候補インデックスを返信できません。', 422);
    if (
      input.aggregatePromptRow !== undefined &&
      (dialog.kind !== 'aggregate' || input.action !== 'prompt')
    )
      throw new StorageError('この画面では明細プロンプトを返信できません。', 422);
    if (input.aggregateAddition && dialog.kind !== 'aggregate')
      throw new StorageError('この画面では明細行を追加できません。', 422);
    if (input.inputItems && dialog.kind !== 'input')
      throw new StorageError('この画面では候補インデックスを返信できません。', 422);
    if (dialog.kind === 'batch') {
      this.batchFrame!.validate(input, dialog);
      Object.assign(values, input.values);
    } else if (
      input.action?.startsWith('batch') ||
      input.batchValues !== undefined ||
      input.batchFollowUp !== undefined ||
      input.edits ||
      input.selectionDelta ||
      input.editOffset !== undefined
    )
      throw new StorageError('この画面では一括操作を実行できません。', 422);
    if (input.action === 'inputPrompt') {
      const field = dialog.fields.find((field) => field.key === input.source);
      if (
        dialog.kind !== 'input' ||
        !field?.prompt ||
        field.promptDiagnostic ||
        !field.editable ||
        field.area === -1 ||
        input.cancel
      )
        throw new StorageError('この入力項目からプロンプトを呼び出せません。', 422);
    }
    if (dialog.kind === 'input') {
      if (input.action && input.action !== 'inputPrompt')
        throw new StorageError('この入力画面では実行できない操作です。', 422);
      for (const [key, index] of Object.entries(input.inputItems ?? {})) {
        const field = dialog.fields.find((field) => field.key === key);
        if (
          !field ||
          field.type !== 'LISTBOX' ||
          !Number.isInteger(index) ||
          index < -1 ||
          index >= field.items.length ||
          (index === -1 && field.items.length)
        )
          throw new StorageError('入力候補のインデックスが不正です: ' + key, 422);
        const currentIndex =
          field.itemIndex ??
          field.items.findIndex((item) => isDeepStrictEqual(item.value, field.value));
        if ((!field.editable || field.area === -1) && index !== currentIndex)
          throw new StorageError('変更できない入力候補です: ' + key, 422);
        const selected = index < 0 ? null : field.items[index]!.value;
        if (Object.hasOwn(input.values, key) && !isDeepStrictEqual(input.values[key], selected))
          throw new StorageError('入力候補の値とインデックスが一致しません: ' + key, 422);
        input = { ...input, values: { ...input.values, [key]: selected } };
      }
      for (const [key, value] of Object.entries(input.values)) {
        const field = dialog.fields.find((field) => field.key === key);
        if (!field) throw new StorageError('入力項目がありません: ' + key, 422);
        if ((!field.editable || field.area === -1) && !isDeepStrictEqual(value, field.value))
          throw new StorageError('変更できない入力項目です: ' + key, 422);
      }
      if (input.cancel)
        Object.assign(
          values,
          Object.fromEntries(
            dialog.fields.map((field) => {
              const value = Object.hasOwn(input.values, field.key)
                ? input.values[field.key]
                : field.value;
              if (!field.editable || field.area === -1) return [field.key, field.value];
              try {
                return [field.key, validateInputFieldValue(field, value, true)];
              } catch (error) {
                throw new StorageError((error as Error).message, 422, field.key);
              }
            }),
          ),
        );
    }
    if (!input.cancel) {
      if (
        ['selectionButton', 'selectionLink'].includes(input.action ?? '') &&
        (dialog.kind !== 'selection' || dialog.referenceId)
      )
        throw new StorageError('この画面では一覧操作を実行できません。', 422);
      if (
        input.action === 'selectionQuery' &&
        (dialog.kind !== 'selection' || dialog.referenceId || !input.query)
      )
        throw new StorageError('この画面では一覧検索を実行できません。', 422);
      if (dialog.kind === 'selection' && !dialog.referenceId) {
        const fn = this.document.functions.find((item) => item.id === dialog.functionId)!;
        const buttons = listButtons(this.document, fn);
        if (input.action === 'selectionButton') {
          const button = buttons.find((item) => item.id === input.source);
          if (!button?.enabled)
            throw new StorageError(button?.reason ?? '一覧ボタンがありません。', 422);
          if (button.action === 'NULL') input = { ...input, action: 'returnNull' };
          if (button.action === 'RETURN_ROWS') input = { ...input, action: 'returnRows' };
        }
        if (input.action === 'returnRows' || input.action === 'returnNull') {
          const action = input.action === 'returnRows' ? 'RETURN_ROWS' : 'NULL';
          if (!buttons.some((button) => button.action === action && button.enabled))
            throw new StorageError(
              input.action === 'returnRows'
                ? 'この一覧では複数行返信を実行できません。'
                : 'この画面では空値を返信できません。',
              422,
            );
        }
        if (input.action === 'selectionLink') {
          const column = fn.columns.find(
            (item) =>
              item.source === input.source &&
              item.visible &&
              !optionTokens(item.options).includes('HIDDEN'),
          );
          const row = input.selection && this.offered.get(this.rowKey(input.selection.key));
          if (!column) throw new StorageError('リンク呼出が定義されていません。', 422);
          if (!row || row.revision !== input.selection?.revision)
            throw new StorageError('候補を再検索して行を選び直してください。', 409);
          const table = this.document.tables.find((item) => item.id === fn.table)!;
          try {
            if (!listLinkedCall(column.options))
              throw new Error('リンク呼出が定義されていません。');
            listLinkedParameters(this.document, table, column.options, row);
          } catch (error) {
            throw new StorageError((error as Error).message, 422);
          }
        }
        if (
          ['selectionButton', 'selectionLink', 'selectionQuery'].includes(input.action ?? '') &&
          input.selections
        ) {
          // A child call suspends the row models, not just their last confirmed return map.
          // Validate unconfirmed checks against retained offers before accepting the step.
          if (input.selections.length > 200 || (rowMode !== 'multiple' && input.selections.length))
            throw new StorageError('この一覧のチェック行が不正です。', 422);
          const keys = new Set<string>();
          for (const selection of input.selections) {
            const key = this.rowKey(selection.key);
            const row = this.offered.get(key);
            if (!row || row.revision !== selection.revision)
              throw new StorageError('候補を再検索して行を選び直してください。', 409);
            if (keys.has(key)) throw new StorageError('同じ行を重複してチェックできません。', 422);
            keys.add(key);
          }
        }
        if (
          input.action &&
          ![
            'returnRows',
            'returnNull',
            'selectionPrompt',
            'selectionButton',
            'selectionLink',
            'selectionQuery',
          ].includes(input.action)
        )
          throw new StorageError('この一覧では実行できない操作です。', 422);
      }
      if (input.action === 'returnNull') {
        if (dialog.kind !== 'selection' || !dialog.allowNull || dialog.referenceId)
          throw new StorageError('この画面では空値を返信できません。', 422);
        const { fn, table } = promptTarget(
          this.document,
          { functionId: dialog.functionId, put: [], get: [] },
          true,
        );
        if (!fn.buttons.some((button) => button.action === 'NULL'))
          throw new StorageError('空値返信のボタンが定義されていません。', 422);
        Object.assign(values, nullSelectionReturn(this.document, fn, table));
      }
      if (dialog.kind === 'aggregate') {
        if (
          ![
            'save',
            'check',
            'aggregateRow',
            'aggregateRowPrepare',
            'aggregateRowDiscard',
            'aggregateReload',
            'aggregateRemove',
            'aggregateOutput',
            'aggregateAddition',
            'delete',
            'prompt',
          ].includes(input.action ?? 'save')
        )
          throw new StorageError('この一括編集では実行できない操作です。', 422);
        const refusalAction =
          input.action === 'aggregateRemove' || input.action === 'aggregateOutput';
        if (refusalAction && !dialog.closingAfterDeleteVeto)
          throw new StorageError('この一括編集では実行できない操作です。', 422);
        if (input.action === 'aggregateRowDiscard' && (!input.row || !input.aggregate))
          throw new StorageError('破棄する行の確認と最新の入力が必要です。', 422);
        if (
          input.action !== 'aggregateReload' &&
          !refusalAction &&
          (input.action === 'aggregateAddition'
            ? !input.aggregateAddition
            : input.action === 'aggregateRow' || input.action === 'aggregateRowPrepare'
              ? !input.row
              : !input.aggregate)
        )
          throw new StorageError('一括編集の入力がありません。', 422);
        if (input.action === 'prompt') {
          const fn = this.document.functions.find((fn) => fn.id === dialog.functionId)!;
          const row =
            input.aggregatePromptRow === undefined
              ? undefined
              : input.aggregate?.rows[input.aggregatePromptRow];
          const fields =
            input.aggregatePromptRow === undefined ? fn.fields : fn.details[0]!.columns;
          const field = fields.find((field) => field.source === input.source && field.visible);
          if (
            !field ||
            !promptCall(field.options) ||
            /(?:^|,)(?:NO_EDIT|NON_EDITABLE)(?:,|$)/.test(field.options) ||
            (input.aggregatePromptRow !== undefined && (!row || row.operation === 'delete'))
          )
            throw new StorageError('表示されたプロンプト項目を選んでください。', 422);
        }
        if (input.aggregateAddition && input.action !== 'aggregateAddition')
          throw new StorageError('行追加操作ではありません。', 422);
        if (
          input.aggregateAddition &&
          (input.aggregateAddition.revision !== dialog.snapshot.revision ||
            this.rowKey(input.aggregateAddition.key) !== this.rowKey(dialog.snapshot.header.key))
        )
          throw new StorageError('表示された一括編集画面を読み直してください。', 409);
        const addition = input.aggregateAddition;
        if (addition?.action === 'call') {
          const button = dialog.buttons?.find((button) => button.id === String(addition.button));
          if (!button?.enabled || !button.action.startsWith('CALL_TO_ADD'))
            throw new StorageError('表示された有効な行追加ボタンを選んでください。', 422);
        }
        if (addition?.action === 'list' && !dialog.snapshot.rowAddition?.offerId) {
          const fn = this.document.functions.find((fn) => fn.id === dialog.functionId)!;
          const selectedButton =
            addition.button === undefined
              ? undefined
              : dialog.buttons?.find((button) => button.id === String(addition.button));
          if (
            (addition.button !== undefined &&
              (!selectedButton?.enabled || selectedButton.action !== 'ADD_SELECTED')) ||
            (fn.buttons.some((button) => button.action === 'ADD_SELECTED') &&
              !dialog.buttons?.some((button) => button.action === 'ADD_SELECTED' && button.enabled))
          )
            throw new StorageError('ADD_SELECTED ボタンは無効です。', 422);
        }
        if (input.aggregate && input.aggregate.revision !== dialog.snapshot.revision)
          throw new StorageError('一括編集の版が変更されています。', 409);
        const operations = dialog.operations ?? {
          save: true,
          check: true,
          add: true,
          remove: true,
          delete: false,
        };
        if (input.action === 'delete') {
          // Number aliases dispatch the final Position slot. An explicit slot must
          // be enabled itself, not merely share DELETE with another enabled slot.
          const button = dialog.buttons?.find((button) => button.id === input.source);
          if (
            !operations.delete ||
            (input.source !== undefined && (!button?.enabled || button.action !== 'DELETE'))
          )
            throw new StorageError('DELETE ボタンは無効です。', 422);
        }
        if (!operations.save && (input.action ?? 'save') === 'save')
          throw new StorageError('UPDATE ボタンは無効です。', 422);
        if (!operations.check && input.action === 'check')
          throw new StorageError('CHECK ボタンは無効です。', 422);
        // Disabling ADD_ROW must not disable rows already authorized by CALL_TO_ADD.
        // Preview ids are owned by the retained frame, not supplied by the requester.
        if (
          !operations.add &&
          (((input.action === 'aggregateRow' || input.action === 'aggregateRowPrepare') &&
            !Object.hasOwn(dialog.previews, input.row?.rowId ?? '')) ||
            input.aggregate?.rows.some(
              (row) =>
                row.operation === 'create' && !Object.hasOwn(dialog.previews, row.rowId ?? ''),
            ))
        )
          throw new StorageError('ADD_ROW ボタンは無効です。', 422);
        if (!operations.remove && input.aggregate?.rows.some((row) => row.operation === 'delete'))
          throw new StorageError('REMOVE_ROW ボタンは無効です。', 422);
      }
      if (dialog.kind === 'record') {
        this.recordFrame!.acceptReply(input, dialog);
        Object.assign(values, input.values);
      }
      if (dialog.kind === 'header') {
        if (isHeaderTreeAction(input.action))
          this.headerFrame!.validateTreeAction(input.action, input.source);
        else if (input.action === 'headerTab') this.headerFrame!.validateTab(input.source ?? '');
        else if (input.action === 'headerButton') this.headerFrame!.button(input.source ?? '');
        else if (input.action === 'headerQuery' && input.query)
          this.headerFrame!.validateFilterQuery(input.query);
        else if (input.action === 'headerPrompt') {
          this.headerFrame!.filterPrompt(input.source ?? '', input.values);
          Object.assign(values, input.values);
        } else if (input.action === 'headerLink' && input.selection)
          this.headerFrame!.linkedAction(input.source ?? '', input.selection);
        else if (input.action === 'headerRow' && input.selection)
          this.headerFrame!.validateRow(input.selection);
        else if (input.action === 'headerRows' && input.selections !== undefined)
          this.headerFrame!.validateRows(input.selections);
        else if (input.action === 'headerCheck' && input.selection)
          this.headerFrame!.validateCheck(input.selection);
        else throw new StorageError('この見出し・明細画面では実行できない操作です。', 422);
      }
      if (
        dialog.kind === 'selection' &&
        ['selectionPrompt', 'selectionButton', 'selectionLink'].includes(input.action ?? '')
      ) {
        const fn = this.document.functions.find((item) => item.id === dialog.functionId);
        const field = fn?.filters.find((item) => item.source === input.source);
        if (
          !fn ||
          dialog.referenceId ||
          (input.action === 'selectionPrompt' &&
            (!field ||
              optionTokens(field.options).some((item) =>
                ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(item),
              ) ||
              !promptCall(field.options)))
        )
          throw new StorageError('この一覧の検索条件から候補を呼び出せません。', 422);
        if (input.action === 'selectionPrompt') {
          try {
            const call = promptCall(field!.options)!;
            recordPromptFunction(this.document, call);
            for (const pair of call.put)
              if (!fn.filters.some((filter) => filter.source === pair.from))
                throw new Error('送信する検索項目がありません: ' + pair.from);
          } catch (error) {
            throw new StorageError(error instanceof Error ? error.message : String(error), 422);
          }
        }
        for (const [index, value] of Object.entries(input.values)) {
          const filter = fn.filters[Number(index)];
          if (!/^\d+$/.test(index) || !filter || (value !== null && typeof value !== 'string'))
            throw new StorageError('検索条件への引数が不正です。', 422);
          if (
            optionTokens(filter.options).some((option) =>
              ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(option),
            )
          ) {
            const fixed =
              dialog.metadata?.filterDefaults?.[index] ?? filterInitialValue(filter.options);
            if (value !== (fixed ?? ''))
              throw new StorageError('変更できない検索条件です: ' + filter.source, 422);
          }
        }
        Object.assign(values, input.values);
      }
      if (dialog.kind === 'selection' && input.action === 'returnRows' && rowMode !== 'multiple')
        throw new StorageError('この一覧では複数行返信を実行できません。', 422);
      if (
        dialog.kind === 'selection' &&
        rowMode === 'none' &&
        ![
          'returnNull',
          'selectionPrompt',
          'selectionButton',
          'selectionLink',
          'selectionQuery',
        ].includes(input.action ?? '')
      )
        throw new StorageError('この一覧では行選択が無効です。', 422);
      if (
        dialog.kind === 'selection' &&
        rowMode === 'multiple' &&
        ![
          'returnNull',
          'selectionPrompt',
          'selectionButton',
          'selectionLink',
          'selectionQuery',
        ].includes(input.action ?? '')
      ) {
        if (
          input.action !== 'returnRows' ||
          !input.selections?.length ||
          input.selections.length > 200
        )
          throw new StorageError('返信する行を1〜200件選んでください。', 422);
        const selected = input.selections.map((item) => {
          const key = this.rowKey(item.key),
            row = this.offered.get(key);
          if (!row || row.revision !== item.revision)
            throw new StorageError('候補を再検索して行を選び直してください。', 409);
          return row;
        });
        if (new Set(selected.map((row) => this.rowKey(row.key))).size !== selected.length)
          throw new StorageError('同じ行を重複して返信できません。', 422);
        selected.sort(
          (a, b) =>
            this.offeredOrder.get(this.rowKey(a.key))! - this.offeredOrder.get(this.rowKey(b.key))!,
        );
        const { fn, table } = promptTarget(
          this.document,
          { functionId: dialog.functionId, put: [], get: [] },
          true,
        );
        try {
          Object.assign(values, multipleSelectionReturn(fn, table, selected, this.document));
        } catch (error) {
          throw new StorageError(
            error instanceof Error ? error.message : '複数行を返信できません。',
            422,
          );
        }
      }
      if (
        dialog.kind === 'selection' &&
        rowMode !== 'multiple' &&
        ![
          'returnNull',
          'selectionPrompt',
          'selectionButton',
          'selectionLink',
          'selectionQuery',
        ].includes(input.action ?? '')
      ) {
        const row = input.selection && this.offered.get(this.rowKey(input.selection.key));
        if (!row || row.revision !== input.selection?.revision)
          throw new StorageError('候補を再検索して行を選び直してください。', 409);
        if (dialog.referenceId) Object.assign(values, row.values);
        else {
          const { fn, table } = promptTarget(
            this.document,
            {
              functionId: dialog.functionId,
              put: [],
              get: [],
            },
            true,
          );
          Object.assign(values, selectionReturn(fn, table, row, dialog.parameters, this.document));
        }
      }
      if (
        dialog.kind === 'option' &&
        (input.choice == null ||
          !Number.isInteger(input.choice) ||
          input.choice < 0 ||
          input.choice >= dialog.options.length)
      )
        throw new StorageError('選択肢を選んでください。', 422);
      for (const field of dialog.fields) {
        const value = Object.hasOwn(input.values, field.key)
          ? input.values[field.key]
          : field.value;
        if (!field.editable || field.area === -1) {
          values[field.key] = field.value;
          continue;
        }
        try {
          values[field.key] = this.headerKeyInput
            ? validateHeaderKeyDialogValue(
                field,
                value,
                this.headerKeyInput.find((item) => item.id === field.key),
              )
            : validateInputFieldValue(field, value);
        } catch (error) {
          throw new StorageError((error as Error).message, 422, field.key);
        }
      }
    }
    if (dialog.kind === 'input') {
      for (const field of dialog.fields)
        if (field.type === 'LISTBOX') {
          const unchanged = isDeepStrictEqual(field.value, values[field.key]);
          field.itemIndex =
            input.inputItems?.[field.key] ??
            (unchanged && field.itemIndex !== undefined
              ? field.itemIndex
              : field.items.findIndex((item) => isDeepStrictEqual(item.value, values[field.key])));
        }
    }
    const waiter = this.pending;
    this.pending = undefined;
    this.state = {
      ...this.state,
      status: 'running',
      pending: undefined,
      sequence: ++this.stateSequence,
    };
    this.next = deferred<ExecutionState>();
    const result = this.next.promise;
    if (
      dialog.kind === 'timerConsole' &&
      (input.choice === 2 ||
        (input.choice === 0 && (!this.state.console?.schedule || input.values.runNow === true)))
    )
      this.pinnedReplies.set(input.stepId, input.stepId);
    else if (dialog.kind !== 'timerConsole' && this.activeConsoleStep)
      this.pinnedReplies.set(input.stepId, this.activeConsoleStep);
    // Idle acknowledgements can retire, but ticks on suspended ancestor frames
    // must remain replayable while nested consoles arm and fire independently.
    if (dialog.kind === 'timerConsole' && this.state.console?.schedule) this.trimReplies();
    this.replies.set(input.stepId, { input: structuredClone(originalInput), result });
    waiter.resolve({ ...input, values });
    return result;
  }

  private refreshSuspendedTimers() {
    const timers = this.suspendedConsoles.flatMap(({ console }) =>
      console.schedule?.armed
        ? [{ title: console.title, generation: console.schedule.generation }]
        : [],
    );
    this.state = { ...this.state, suspendedTimers: timers.length ? timers : undefined };
  }
  private popSuspendedConsole(frame: SuspendedConsole) {
    if (this.suspendedConsoles.at(-1) !== frame)
      throw new Error('タイマー・コンソールの復帰順序が不正です。');
    this.suspendedConsoles.pop();
    this.refreshSuspendedTimers();
  }
  private trimReplies(latest?: string) {
    for (const id of this.replies.keys())
      if (!this.pinnedReplies.has(id) && id !== latest) this.replies.delete(id);
  }
  private unpinTick(step?: string) {
    if (step)
      for (const [id, owner] of this.pinnedReplies)
        if (owner === step) this.pinnedReplies.delete(id);
  }

  private async dialog(
    dialog: ScriptDialog,
    preserveSelection = false,
    headerKeyInput?: ModelField[],
  ) {
    this.assertTransactionOwner();
    if (this.externalScript) throw externalScriptInteraction();
    this.authorize?.('presentation');
    if (this.exceptionDiagnostics.size) {
      const messages = [...this.exceptionDiagnostics].filter(
        (message) => !dialog.message.includes(message),
      );
      this.exceptionDiagnostics.clear();
      dialog = {
        ...dialog,
        message: [dialog.message, ...messages].filter(Boolean).join('\n'),
        messageSeverity: 'error',
      };
    }
    if (!preserveSelection) {
      this.offered.clear();
      this.offeredOrder.clear();
      this.selectionQuery = '';
    }
    this.pending = deferred<ExecutionReply>();
    this.headerKeyInput = headerKeyInput;
    this.state = {
      ...this.state,
      status: 'waiting',
      pending: { stepId: randomUUID(), dialog },
    };
    this.emit();
    return this.pending.promise;
  }

  cancel(message = '処理を中止しました。'): Promise<ExecutionState> {
    if (['completed', 'failed', 'cancelled'].includes(this.state.status))
      return Promise.resolve(this.visibleState());
    if (this.stopped) return this.next.promise;
    this.stopped = true;
    this.outputAbort.abort(new Error(message));
    for (const interrupt of this.cancelWaiters) interrupt(new Error(message));
    if (this.pending) {
      this.next = deferred<ExecutionState>();
      const pending = this.pending;
      this.pending = undefined;
      pending.reject(new Error(message));
    }
    return this.next.promise;
  }

  private emit() {
    this.state = { ...this.state, sequence: ++this.stateSequence, logs: [...this.state.logs] };
    this.next.resolve(this.visibleState());
  }
  private consoleLine(message: string, replace = false) {
    const console = this.state.console;
    if (!console) return;
    const lines = [...console.lines];
    const previous = replace && lines.length ? lines.pop() : undefined;
    const previousTime = previous?.match(/\(\d{2}-\d{2}:\d{2}:\d{2}\)$/)?.[0];
    const now = new Date();
    const [day, hour, minute, second] = [
      now.getDate(),
      now.getHours(),
      now.getMinutes(),
      now.getSeconds(),
    ].map((value) => String(value).padStart(2, '0'));
    const time = `${day}-${hour}:${minute}:${second}`;
    const bounded = boundedConsoleText(message);
    const all = [
      ...lines,
      ...`> ${bounded.text} ${previousTime ? previousTime + ' - ' : ''}(${time})`.split('\n'),
    ];
    const limit = this.timerLimits.lines ?? 200;
    const omitted = console.omitted + bounded.omittedLines + Math.max(0, all.length - limit);
    this.state = {
      ...this.state,
      sequence: ++this.stateSequence,
      console: { ...console, lines: all.slice(-limit), omitted },
    };
  }
  /** The single error-level classifier: called only from native exception
   * catches, never for guest RETURN_CODE99/RETURN_MESSAGE or ordinary logging.
   * Keep provenance outside Maps and preserve it for both dialogs and log replay. */
  private recordExceptionDiagnostic(message: string, alreadyLogged = false) {
    if (!alreadyLogged) this.appendLog(message);
    this.exceptionDiagnostics.add(message);
    const count =
      this.state.console || this.retainedConsoleRecord
        ? boundedConsoleText(message).text.split('\n').length
        : 1;
    const first = Math.max(this.consoleProcessOmitted ? 1 : 0, this.state.logs.length - count);
    this.state = {
      ...this.state,
      errorDiagnostics: [...new Set([...(this.state.errorDiagnostics ?? []), message])].slice(-200),
      errorLogIndices: [
        ...new Set([
          ...(this.state.errorLogIndices ?? []),
          ...Array.from({ length: this.state.logs.length - first }, (_, index) => first + index),
        ]),
      ].slice(-200),
    };
  }

  /** Delete a process entry and its identity together. Diagnostic history is
   * separate, so bounded log retention never erases a caught exception alert. */
  private deleteLog(index: number) {
    if (index < 0 || index >= this.state.logs.length) return;
    this.state = {
      ...this.state,
      logs: this.state.logs.filter((_, position) => position !== index),
      errorLogIndices: (this.state.errorLogIndices ?? [])
        .filter((position) => position !== index)
        .map((position) => (position > index ? position - 1 : position)),
    };
  }
  private replaceLastStatusLog() {
    const index = this.state.logs.length - 1;
    // Native exceptions have a separate popup/log channel, not a replaceable
    // status line. Keep them, and append the new ordinary status instead.
    if (
      index >= (this.consoleProcessOmitted ? 1 : 0) &&
      !this.state.errorLogIndices?.includes(index)
    )
      this.deleteLog(index);
  }

  private scriptProcessLog(message: string) {
    this.guard();
    this.appendLog(message);
    if (!this.state.console && !this.retainedConsoleRecord)
      while (this.state.logs.length > 200) this.deleteLog(0);
  }

  /** All console-owned process messages share a bounded, visibly truncated log. */
  private appendLog(message: string) {
    if (!this.state.console && !this.retainedConsoleRecord) {
      this.state = {
        ...this.state,
        sequence: ++this.stateSequence,
        logs: [...this.state.logs, message],
      };
      return;
    }
    const prefix = this.consoleProcessOmitted ? 1 : 0;
    const previous = this.consoleProcessOmitted ? this.state.logs.slice(1) : this.state.logs;
    const indices = (this.state.errorLogIndices ?? [])
      .map((index) => index - prefix)
      .filter((index) => index >= 0);
    const bounded = boundedConsoleText(message);
    const all = [...previous, ...bounded.text.split('\n')];
    const limit = this.timerLimits.lines ?? 200;
    if (this.consoleProcessOmitted || bounded.omittedLines || all.length > limit) {
      this.consoleProcessOmitted += bounded.omittedLines + Math.max(0, all.length - (limit - 1));
      this.state = {
        ...this.state,
        sequence: ++this.stateSequence,
        ...(this.state.console
          ? { console: { ...this.state.console, processOmitted: this.consoleProcessOmitted } }
          : {}),
        logs: [`${this.consoleProcessOmitted} lines omitted`, ...all.slice(-(limit - 1))],
        errorLogIndices: indices
          .map((index) => index - Math.max(0, all.length - (limit - 1)) + 1)
          .filter((index) => index >= 1),
      };
    } else
      this.state = {
        ...this.state,
        sequence: ++this.stateSequence,
        logs: all,
        errorLogIndices: indices,
      };
  }
  private recordConsole() {
    const console = this.state.console;
    if (!console) return;
    const process = this.consoleProcessOmitted ? this.state.logs.slice(1) : this.state.logs;
    const lines = [...process, ...console.lines];
    const previousOmitted = console.omitted + this.consoleProcessOmitted;
    const limit = this.timerLimits.lines ?? 200;
    if (!previousOmitted && lines.length <= limit) {
      this.state.logs = lines;
      return 0;
    } else {
      // Preserve recent process and console records when both overflow; otherwise
      // numerous child-call notices can evict every process message at close.
      const processCount = Math.min(
        process.length,
        limit - 1 - Math.min(console.lines.length, Math.floor(limit / 2)),
      );
      const consoleCount = Math.min(console.lines.length, limit - 1 - processCount);
      const kept = [
        ...(processCount ? process.slice(-processCount) : []),
        ...(consoleCount ? console.lines.slice(-consoleCount) : []),
      ];
      const omitted = previousOmitted + lines.length - kept.length;
      this.state.errorLogIndices = (this.state.errorLogIndices ?? [])
        .map(
          (index) =>
            index - (this.consoleProcessOmitted ? 1 : 0) - (process.length - processCount) + 1,
        )
        .filter((index) => index >= 1 && index <= processCount);
      this.state.logs = [`${omitted} lines omitted`, ...kept];
      return omitted;
    }
  }
  /** No transaction or SQLite lock remains while a root console awaits a user. */
  private async waitConsole() {
    const console = this.state.console!;
    endTransaction(this.db, false);
    let choice: number | undefined;
    try {
      const reply = await this.dialog(
        {
          kind: 'timerConsole',
          title: console.title,
          message: '',
          options: [],
          fields: [],
          executed: console.executed,
        },
        true,
      );
      choice = reply.choice;
      return reply;
    } finally {
      // Exiting/cancelling does not need a writer lock. On a failed Start lock,
      // restore the clean savepoints with a deferred transaction before unwinding.
      try {
        this.db.exec(this.stopped || choice === 1 || choice === 4 ? 'BEGIN' : 'BEGIN IMMEDIATE');
        this.rebaseBoundaries(false);
      } catch (error) {
        if (!this.db.isTransaction) {
          this.db.exec('BEGIN');
          this.rebaseBoundaries(false);
        }
        throw error;
      }
    }
  }
  private resetTimerExpiry(armed = false) {
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => void this.cancel('入力待ちの有効時間を超えたため処理を中止しました。'),
      armed ? this.timerLeaseMs : 300000,
    );
    this.timer.unref();
  }
  private updateTimer(patch: Partial<ConsoleSchedule>) {
    const console = this.state.console!;
    this.state = {
      ...this.state,
      sequence: ++this.stateSequence,
      console: { ...console, schedule: { ...console.schedule!, ...patch } },
    };
  }
  private timerTarget(time: string, repeat: boolean, runOnOffDays: boolean) {
    const parsed = parseTimerOption(time);
    if (parsed.kind !== 'schedule') throw new Error('TimerOption: 時刻を指定してください。');
    const target = nextTimerTarget(parsed.schedule, {
      timeZone: this.state.console!.timeZone,
      now: this.timerClock(),
      repeat,
      alreadyRun: false,
      runOnOffDays,
      calendar: { configured: this.session.calendarConfigured, offDates: this.session.offDates },
    });
    if (target === undefined) throw new Error('次のタイマー時刻がありません。');
    return target;
  }
  private async nextConsoleTick() {
    for (;;) {
      const reply = await this.waitConsole();
      if (reply.choice === 1 || reply.choice === 4) {
        if (reply.choice === 4) this.consoleReturnToMenu = true;
        const schedule = this.state.console!.schedule;
        if (schedule?.armed) {
          this.updateTimer({
            armed: false,
            generation: ++this.timerGeneration,
            target: undefined,
          });
          this.consoleLine('タイマーを停止しました。');
        }
        return false;
      }
      const schedule = this.state.console!.schedule;
      if (!schedule) {
        this.activeConsoleStep = reply.stepId;
        return true;
      }
      if (reply.choice === 0) {
        const { time, repeat, runNow, runOnOffDays } = reply.values as {
          time: string;
          repeat: boolean;
          runNow: boolean;
          runOnOffDays: boolean;
        };
        const generation = ++this.timerGeneration;
        if (runNow) {
          this.updateTimer({
            time,
            repeat: false,
            runNow,
            runOnOffDays,
            armed: false,
            generation,
            target: undefined,
          });
          this.resetTimerExpiry();
          this.activeConsoleStep = reply.stepId;
          return true;
        }
        const target = this.timerTarget(time, repeat, runOnOffDays);
        this.updateTimer({ time, repeat, runNow, runOnOffDays, armed: true, generation, target });
        this.consoleLine('次回の実行予定: ' + new Date(target).toISOString());
        this.resetTimerExpiry(true);
      } else if (reply.choice === 2) {
        if (
          schedule.armed &&
          reply.values.generation === schedule.generation &&
          reply.values.target === schedule.target
        ) {
          this.resetTimerExpiry();
          this.activeConsoleStep = reply.stepId;
          return true;
        }
      } else if (reply.choice === 3) {
        this.updateTimer({ armed: false, generation: ++this.timerGeneration, target: undefined });
        this.consoleLine('タイマーを停止しました。');
      }
    }
  }
  /** Keep a waiting reservation alive only while its owning tab is present. */
  renewTimer(generation: number): ExecutionState {
    this.authorize?.('timer');
    const schedule = this.state.console?.schedule;
    if (
      !schedule?.armed ||
      schedule.generation !== generation ||
      this.state.pending?.dialog.kind !== 'timerConsole'
    )
      throw new StorageError('タイマーの世代または待機状態が変更されています。', 409);
    this.resetTimerExpiry(true);
    return this.visibleState();
  }
  /** Stop invalidates the generation even if the current tick is suspended in a child. */
  stopTimer(generation: number): Promise<ExecutionState> {
    this.authorize?.('timer');
    const schedule = this.state.console?.schedule;
    if (!schedule?.armed || schedule.generation !== generation) {
      const ancestor = this.suspendedConsoles.findLast(
        (frame) =>
          frame.console.schedule?.armed && frame.console.schedule.generation === generation,
      );
      if (!ancestor) throw new StorageError('タイマーは既に停止しています。', 409);
      // A Stop issued from the previously visible parent must still fence that
      // parent after its tick has reached a child console, without stopping the child.
      const current = this.state.console;
      this.state = { ...this.state, console: ancestor.console };
      this.updateTimer({ armed: false, generation: ++this.timerGeneration, target: undefined });
      this.consoleLine('タイマーを停止しました。');
      ancestor.console = this.state.console!;
      this.state = { ...this.state, console: current, sequence: ++this.stateSequence };
      this.refreshSuspendedTimers();
      return Promise.resolve(this.visibleState());
    }
    if (this.state.pending?.dialog.kind === 'timerConsole')
      return this.reply({
        stepId: this.state.pending.stepId,
        cancel: false,
        choice: 3,
        values: { generation },
      });
    this.updateTimer({ armed: false, generation: ++this.timerGeneration, target: undefined });
    this.consoleLine('タイマーを停止しました。');
    this.state = { ...this.state, sequence: ++this.stateSequence };
    return Promise.resolve(this.visibleState());
  }
  private rememberHostFailure(error: unknown) {
    if (isTerminalHostError(error)) this.terminalHostFailure ??= error;
  }
  private hostTurn<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      this.rememberHostFailure(error);
      throw error;
    }
  }
  /** A trusted denial remains terminal even if a guest catches or replaces it. */
  private authorize(phase: ExecutionAuthorizationPhase) {
    // Authenticated read/replay still works after a failed run. Execution turns
    // and checkpoints remain poisoned; the hook separately revalidates readers.
    if (this.terminalHostFailure && phase !== 'reply' && phase !== 'output')
      throw this.terminalHostFailure;
    try {
      this.authorizationHook?.(phase);
    } catch (error) {
      this.terminalHostFailure = terminalHostError(error);
      throw this.terminalHostFailure;
    }
  }
  private guard() {
    if (this.terminalHostFailure) throw this.terminalHostFailure;
    if (this.stopped) throw new Error('処理を中止しました。');
    this.assertTransactionOwner();
    this.authorize?.('dispatch');
    const limit = this.state.console?.schedule ? (this.timerLimits.operations ?? 10000) : 10000;
    if (++this.operations > limit) throw webLimitRefusal('処理のAPI呼出回数が上限を超えました。');
  }
  private resetSession() {
    restoreRuntimeSession(this.session, this.checkpoint);
  }
  /** Native closeFunction dereferences its final code before committing shared writes.
   * Explicit script commits remain independent of a transient return map. */
  private commitReturn(returnMap: ScriptParameters, functionId: string) {
    validateReturnMap(returnMap, functionId);
    if (returnMap.RETURN_CODE !== '99' && !TableEvaluators.inOperation(this.db)) this.commit();
  }
  /** Export the live graph before an automatic checkpoint, not in post-commit cleanup. */
  private captureBeforeCheckpoint(rules: RuleExecution, capture?: (graph: MapTransfer) => void) {
    try {
      const graph = rules.mapGraph();
      capture?.(graph);
      return graph;
    } catch (error) {
      this.terminalHostFailure ??= terminalHostError(error);
      throw this.terminalHostFailure;
    }
  }
  private markWrite() {
    TableEvaluators.noteWrite(this.db, () => {
      this.dirty = true;
    });
  }
  private commit() {
    if (this.terminalHostFailure) throw this.terminalHostFailure;
    this.assertTransactionOwner();
    if (TableEvaluators.inOperation(this.db))
      throw new Error('TableEvaluatorの更新ルール内では取引の確定・取消はできません。');
    if (this.previewDepth) throw new Error('入力確認中は変更を確定できません。');
    assertTransactionCheckpointAllowed(this.db);
    if (this.failedChild) throw new Error('失敗した処理の変更は確定できません。');
    // No synchronous commit may cross an account/grant revocation observed by
    // the trusted host; a thrown check unwinds through the normal rollback.
    this.authorize?.('commit');
    try {
      endTransaction(this.db, true);
    } catch (error) {
      if (!this.db.isOpen || !this.db.isTransaction) throw this.loseTransaction(error);
      throw error;
    }
    this.dirty = false;
    this.state = { ...this.state, sequence: ++this.stateSequence, commits: this.state.commits + 1 };
    this.checkpoint = structuredClone(this.session);
    this.sessionCheckpointRevision++;
    this.outputCheckpoint = new Set(this.outputs.keys());
    this.publishSession(structuredClone(this.session), 'commit');
    this.db.exec('BEGIN IMMEDIATE');
    this.rebaseBoundaries();
  }

  private async batch(
    functionId: string,
    parameters: ScriptParameters,
    depth: number,
    transfer: MapTransfer | undefined,
    capture: (graph: MapTransfer) => void,
  ) {
    const fn = this.document.functions.find((fn) => fn.id === functionId)!;
    const table = this.document.tables.find((table) => table.id === fn.table);
    if (!table) throw new Error('一括編集のテーブルがありません。');
    const outer = this.selectionState();
    const parentFrame = this.batchFrame;
    this.resetSelection();
    const frame = new BatchNavigation(
      this.db,
      this.document,
      fn,
      () => this.offered,
      (key) => currentApplicationRevision(this.db, functionId, key),
    );
    this.batchFrame = frame;
    const closeMaps = () => {
      if (this.selectionRules) {
        try {
          const { graph, ...maps } = this.selectionRules.snapshotMaps();
          capture(graph);
          return maps;
        } catch (error) {
          this.terminalHostFailure ??= terminalHostError(error);
          throw this.terminalHostFailure;
        }
      }
      const contract = this.selectionContract;
      if (contract?.graph && contract.graph !== transfer) capture(contract.graph);
      return {
        parameters: contract?.parameters ?? parameters,
        returnMap: contract?.returned ?? { ...parameters, RETURN_CODE: '21' },
      };
    };
    const guardWriteTargets = () => {
      assertMainWrite(this.db, this.document.id, table, 'XF110 detail');
      frame.grouping.assertWritable();
    };
    try {
      const filters: RecordValues = {};
      for (const filter of fn.filters)
        if (Object.hasOwn(parameters, filter.source)) {
          const value = parameters[filter.source];
          if (
            value !== null &&
            !isLongTransfer(value) &&
            !['string', 'number', 'boolean'].includes(typeof value)
          )
            throw new Error('検索条件への引数が不正です: ' + filter.source);
          filters[filter.source] =
            value === null ? null : isLongTransfer(value) ? value.$xteaLong : String(value);
        }
      this.selectionContract = {
        parameters,
        returned: { ...parameters, RETURN_CODE: '21' },
        initialReturn: { put: { RETURN_CODE: '21' }, remove: [] },
        graph: transfer,
      };
      // XF110 consumes only on the editable-filter branch (execute:426–445).
      // With no editable filter even an invalid INITIAL_MESSAGE remains an ordinary value.
      const hasEditableFilter = fn.filters.some(
        (filter) =>
          !optionTokens(filter.options).some((token) =>
            ['HIDDEN', 'NON_EDITABLE', 'NO_EDIT'].includes(token),
          ),
      );
      const consumedMessage = hasEditableFilter ? consumeInitialMessage(parameters) : undefined;
      const initialReturn = this.selectionContract.initialReturn!;
      if (consumedMessage !== undefined)
        initialReturn.put.INITIAL_MESSAGE = this.selectionContract.returned.INITIAL_MESSAGE;
      const routeReturnTo = (target: unknown) => {
        if (this.selectionRules) this.selectionRules.routeReturnTo(target);
        else if (String(target ?? '') === functionId) initialReturn.remove = ['RETURN_TO'];
      };
      let message = consumedMessage ?? '';
      const metadata = applicationFilterMetadata(this.db, functionId, JSON.stringify(filters));
      const listing = (): Extract<ScriptDialog, { kind: 'selection' }> => ({
        kind: 'selection',
        functionId,
        parameters: filters,
        metadata,
        title: fn.name,
        message: '',
        fields: [],
        options: [],
      });
      if (batchListsOnOpen(fn)) await this.querySelection(listing(), { offset: 0 }, depth);
      for (;;) {
        if (frame.close) {
          if (frame.close.message) this.appendLog(frame.close.message);
          const maps = closeMaps();
          return { ...maps, normalErrorReturn: maps.returnMap.RETURN_CODE === '99' };
        }
        const dialog: BatchDialog = {
          kind: 'batch',
          functionId,
          stage: frame.stage,
          title: fn.name,
          message,
          fields: [],
          options: [],
          parameters: filters,
          filters: frame.filters,
          page: this.selectionPage,
          query: this.selectionLastQuery,
          sort: frame.sort,
          selected: frame.selected,
          rows: frame.rows,
          editOffset: frame.editOffset,
          editable: frame.rows.map((row) => frame.editable(row)),
          lists: frame.rows.map((row) => frame.lists(row)),
          choices: this.selectionPage?.fieldChoices ?? metadata.fieldChoices ?? {},
          metadata,
          buttons: batchButtons(this.document, fn, frame.stage),
          batch: frame.stage === 'edit' ? frame.grouping.input(this.selectionRules) : undefined,
          dependencies: [
            'CHECKは業務データを保存しません。更新検査のエラーは修正して再試行できます。',
          ],
        };
        const reply = await this.dialog(dialog, true);
        this.guard();
        const button =
          reply.action === 'batchButton'
            ? dialog.buttons.find((button) => button.id === reply.source)
            : undefined;
        if (reply.cancel || button?.action === 'EXIT') {
          if (reply.cancel && reply.source === 'MENU') {
            if (this.selectionRules) this.selectionRules.routeReturnTo('MENU');
            else this.selectionContract.returned.RETURN_TO = 'MENU';
          }
          // XF110.closeFunction only logs/closes. Navigation must not commit caller writes.
          const maps = closeMaps();
          return { ...maps, normalErrorReturn: maps.returnMap.RETURN_CODE === '99' };
        }
        frame.accept(reply);
        for (const edit of reply.edits ?? []) {
          const row = frame.rows.find((row) => batchRowKey(row.key) === batchRowKey(edit.key))!;
          this.selectionRules?.markDetailInputs(row.values, Object.keys(edit.values));
        }
        message = '';
        if (reply.action === 'batchQuery') {
          const query = reply.query!;
          const readKey = (query: Parameters<typeof applicationList>[2] | undefined) =>
            JSON.stringify([
              query?.search ?? '',
              query?.filters ?? '',
              query?.sort ?? '',
              query?.direction ?? 'asc',
              query?.reverseOrder ?? false,
              query?.refresh ?? null,
            ]);
          const fresh = !query.more && readKey(query) !== readKey(this.selectionLastQuery);
          await this.querySelection(listing(), query, depth);
          if (fresh) frame.selected = [];
          frame.selected = frame.selected.filter(
            (selection) =>
              this.offered.get(batchRowKey(selection.key))?.revision === selection.revision,
          );
          if (fresh) {
            frame.filters = {
              ...this.selectionPage?.filterDefaults,
              ...JSON.parse(query.filters ?? '{}'),
            };
            frame.sort = undefined;
          }
          if (frame.sort && reply.query!.more) this.sortBatch(frame, filters);
        } else if (reply.action === 'batchSort') {
          frame.sort = { source: reply.query!.sort!, direction: reply.query!.direction };
          this.sortBatch(frame, filters);
        } else if (reply.action === 'batchPrompt') {
          const attempt = this.boundary();
          const failedBefore = this.failedChild;
          try {
            const field = fn.filters.find((field) => field.source === reply.source)!;
            const call = promptCall(field.options)!;
            const target = recordPromptFunction(this.document, call);
            const current = { ...metadata.filterDefaults, ...frame.filters };
            const sent = {
              ...promptParameters(
                call,
                (source) =>
                  current[String(fn.filters.findIndex((filter) => filter.source === source))],
              ),
              RETURN_TO: functionId,
            };
            const child = await this.invoke(target.id, sent, depth + 1);
            if (this.failedChild !== failedBefore)
              throw new Error(
                String(child.returnMap.RETURN_MESSAGE ?? '候補の呼出に失敗しました。'),
              );
            // XF110.returnTo (756–765) uses the same caller-map routing as XF100.
            const routed = xf100ReturnTo(
              functionId,
              this.selectionRules?.returnMap() ?? this.selectionContract.returned,
              child.returnMap.RETURN_TO,
            );
            routeReturnTo(child.returnMap.RETURN_TO);
            this.selectionContract.returned = routed.returnMap;
            if (routed.close) {
              this.endBoundary(attempt);
              return closeMaps();
            }
            const mapped = promptResult(call, child.returnMap, this.document, target, 'non99');
            for (const [index, filter] of fn.filters.entries())
              if (
                Object.hasOwn(mapped, filter.source) &&
                !optionTokens(filter.options).some((token) =>
                  ['HIDDEN', 'NON_EDITABLE', 'NO_EDIT'].includes(token),
                )
              )
                frame.filters[String(index)] = mapped[filter.source]!;
            message = String(child.returnMap.RETURN_MESSAGE ?? '');
            this.endBoundary(attempt);
          } catch (error) {
            this.endBoundary(attempt, true);
            if (this.stopped) throw error;
            this.failedChild = failedBefore;
            message =
              '候補の呼出を終了しました: ' +
              (error instanceof Error ? error.message : String(error));
          }
        } else if (reply.action === 'batchFieldList') {
          await frame.grouping.applyList(
            reply.source!,
            dialog.batch!.lists![reply.source!]![reply.choice!]!,
          );
        } else if (reply.action === 'batchFieldPrompt') {
          const attempt = this.boundary();
          const failedBefore = this.failedChild;
          const before = { ...frame.grouping.values };
          try {
            const target = frame.grouping.promptTarget(reply.source!);
            const child = await this.invoke(
              target.functionId,
              { ...target.parameters, RETURN_TO: functionId },
              depth + 1,
            );
            if (this.failedChild !== failedBefore)
              throw new Error(
                String(child.returnMap.RETURN_MESSAGE ?? '候補の呼出に失敗しました。'),
              );
            const routed = xf100ReturnTo(
              functionId,
              this.selectionRules?.returnMap() ?? this.selectionContract.returned,
              child.returnMap.RETURN_TO,
            );
            routeReturnTo(child.returnMap.RETURN_TO);
            this.selectionContract.returned = routed.returnMap;
            if (routed.close) {
              this.endBoundary(attempt);
              return closeMaps();
            }
            await frame.grouping.applyPrompt(reply.source!, child.returnMap);
            message = String(child.returnMap.RETURN_MESSAGE ?? '');
            this.endBoundary(attempt);
          } catch (error) {
            this.endBoundary(attempt, true);
            Object.keys(frame.grouping.values).forEach((key) => delete frame.grouping.values[key]);
            Object.assign(frame.grouping.values, before);
            if (this.stopped) throw error;
            this.failedChild = failedBefore;
            message = error instanceof Error ? error.message : String(error);
          }
        } else if (reply.action === 'batchList') {
          const index = frame.rows.findIndex(
            (row) => batchRowKey(row.key) === batchRowKey(reply.selection!.key),
          );
          try {
            const candidate = dialog.lists[index]![reply.source!]![reply.choice!]!;
            frame.applyList(frame.rows[index]!, reply.source!, candidate);
            this.selectionRules?.markDetailInputs(frame.rows[index]!.values, [
              ...Object.keys(candidate.key),
              reply.source!,
            ]);
          } catch (error) {
            message = error instanceof Error ? error.message : String(error);
          }
        } else if (reply.action === 'batchCellPrompt') {
          const row = frame.rows.find(
            (row) => batchRowKey(row.key) === batchRowKey(reply.selection!.key),
          )!;
          const column = fn.columns.find((column) => column.source === reply.source)!;
          const call = promptCall(column.options)!;
          const attempt = this.boundary();
          const failedBefore = this.failedChild;
          try {
            const target = recordPromptFunction(this.document, call);
            const child = await this.invoke(
              target.id,
              { ...promptParameters(call, (source) => row.values[source]), RETURN_TO: functionId },
              depth + 1,
            );
            if (this.failedChild !== failedBefore)
              throw new Error(
                String(child.returnMap.RETURN_MESSAGE ?? '候補の呼出に失敗しました。'),
              );
            const routed = xf100ReturnTo(
              functionId,
              this.selectionRules?.returnMap() ?? this.selectionContract.returned,
              child.returnMap.RETURN_TO,
            );
            routeReturnTo(child.returnMap.RETURN_TO);
            this.selectionContract.returned = routed.returnMap;
            if (routed.close) {
              this.endBoundary(attempt);
              return closeMaps();
            }
            // XF110_SubList:5538–5567: cells, unlike main-list filters, exchange only 00.
            const mapped = promptResult(call, child.returnMap, this.document, target, '00');
            frame.applyPrompt(row, mapped, dialog);
            this.selectionRules?.markDetailInputs(row.values, Object.keys(mapped));
            message = String(child.returnMap.RETURN_MESSAGE ?? '');
            this.endBoundary(attempt);
          } catch (error) {
            this.endBoundary(attempt, true);
            if (this.stopped) throw error;
            this.failedChild = failedBefore;
            message =
              '候補の呼出を終了しました: ' +
              (error instanceof Error ? error.message : String(error));
          }
        } else if (button?.action === 'NEXT') {
          const offers = frame
            .offers()
            .sort(
              (a, b) =>
                this.offeredOrder.get(batchRowKey(a.key))! -
                this.offeredOrder.get(batchRowKey(b.key))!,
            );
          const rules = this.selectionRules!;
          // NEXT dispatches BU detail and BC group phases; neither may run when
          // a selected write target is read-only or a numeric group key relies
          // on native Double precision. Refuse with its source/row position.
          try {
            guardWriteTargets();
            frame.grouping.assertKeys(offers);
          } catch (error) {
            if (!(error instanceof StorageError)) throw error;
            message = error.message;
            continue;
          }
          rules.setBatchEditing(true);
          frame.stage = 'edit';
          frame.grouping.prepare(rules);
          frame.enter(
            await applicationBatchRows(this.db, functionId, offers, rules, frame.rows),
            (row, sources) => rules.markDetailInputs(row.values, sources),
          );
          await frame.grouping.initialize(frame.rows, rules);
        } else if (reply.action === 'batchCheck' || button?.action === 'UPDATE') {
          // CHECK uses a preview transaction; refuse remote targets before it or BU/BC.
          try {
            guardWriteTargets();
          } catch (error) {
            if (!(error instanceof StorageError)) throw error;
            message = error.message;
            continue;
          }
          const checking = reply.action === 'batchCheck';
          const endPreview = checking ? beginTransactionPreview(this.db) : undefined;
          const attempt = this.boundary();
          const rules = this.selectionRules!;
          const failedBefore = this.failedChild;
          let checkCompleted = false;
          rules.setBatchEditing(true);
          const endBatchFaultBoundary = checking
            ? undefined
            : rules.beginBatchUpdateFaultBoundary();
          if (checking) this.previewDepth++;
          try {
            frame.grouping.assertKeys(frame.rows);
            const rewindBatchFault = (message: string) => {
              this.guard();
              if (frame.close || this.failedChild !== failedBefore) return false;
              this.rollback();
              this.recordExceptionDiagnostic(message);
              return true;
            };
            const endDetailValidation = !checking
              ? rules.beginBatchDetailValidation((message) =>
                  // XFTableEvaluator.insert catches its AC exception and returns
                  // the count after the SubList owner's shared rollback.
                  rewindBatchFault('TableEvaluator AC: ' + message),
                )
              : undefined;
            let validation: Awaited<ReturnType<typeof applicationValidateBatchRows>>;
            try {
              validation = await applicationValidateBatchRows(
                this.db,
                functionId,
                frame.rows,
                rules,
                frame.grouping.configuration?.links.map((link) => link.source),
                checking
                  ? undefined
                  : (error) => {
                      // SubList.fetchDetailReferRecords catches each late BU script
                      // exception, rewinds the shared transaction, then returns to countErrors.
                      if (!rewindBatchFault(error.message)) throw error;
                    },
              );
            } finally {
              endDetailValidation?.();
            }
            await frame.grouping.check(rules, frame.rows);
            if (frame.close) {
              this.endBoundary(attempt, true);
              continue;
            }
            if (validation.errors.length) {
              this.endBoundary(attempt, true);
              message = validation.errors.join('\n');
              const first = frame.rows.findIndex((row) =>
                Object.values(row.fieldStates ?? {}).some((state) => state.invalid),
              );
              if (first >= 0) frame.editOffset = Math.floor(first / 50) * 50;
            } else if (checking) {
              this.endBoundary(attempt, true);
              message = '全行の更新検査が完了しました。業務データは未保存です。';
            } else {
              const prepared = new Map(
                validation.prepared.map((entry) => [batchRowKey(entry.before!.key), entry]),
              );
              const inserted = await frame.grouping.update(
                rules,
                frame.rows,
                async (row, _links, projectedRows) => {
                  const entry = prepared.get(batchRowKey(row.key))!;
                  await applicationPersistBatchRow(
                    this.db,
                    rules,
                    this.document,
                    entry,
                    row,
                    projectedRows,
                  );
                  this.markWrite();
                  if (frame.close || this.failedChild !== failedBefore)
                    throw new Error('更新中の子処理が終了または失敗しました。');
                },
                async (target, parameters) => {
                  const failedBeforeCall = this.failedChild;
                  const child = await this.invoke(target, parameters, depth + 1);
                  this.guard();
                  if (this.failedChild !== failedBeforeCall)
                    throw new Error(
                      String(child.returnMap.RETURN_MESSAGE ?? '子の処理が失敗しました。'),
                    );
                  return child;
                },
              );
              rules.mergeReturnMap({
                RETURN_CODE: '20',
                RETURN_MESSAGE:
                  `${frame.rows.length}件の${table.name}を更新しました。` +
                  (inserted
                    ? `${inserted}件の${frame.grouping.configuration!.table.name}を登録しました。`
                    : ''),
              });
              const maps = closeMaps();
              this.endBoundary(attempt);
              this.commitReturn(maps.returnMap, functionId);
              return maps;
            }
            checkCompleted = checking;
          } catch (error) {
            this.endBoundary(attempt, true);
            if (this.stopped || isTerminalHostError(error)) throw error;
            if (!(error instanceof StorageError) || error instanceof RuleScriptError) throw error;
            // Native batch-field/BC validation contributes to the ordinary error
            // count. Do not mistake a generic422/refusal/exception for that count.
            checkCompleted =
              checking &&
              error instanceof FieldValidationError &&
              !frame.close &&
              this.failedChild === failedBefore;
            this.failedChild = failedBefore;
            message = error.message;
          } finally {
            endBatchFaultBoundary?.();
            if (checking) this.previewDepth--;
            endPreview?.();
          }
          // XF110_SubList:1449–1452 explicitly commits the shared manual
          // connection after CHECK, even with validation errors. First discard
          // speculative CHECK writes/numbering; then checkpoint the caller's
          // pending state through the normal audit/version/session boundary.
          // Ordinary detail and batch-field diagnostics both reach this point;
          // closing, real exceptions and refused unsupported forms never do.
          if (checkCompleted) this.commit();
        } else if (button?.action === 'PREV') {
          frame.stage = 'main';
          this.selectionRules?.setBatchEditing(false);
        } else if (reply.action === 'batchEdit')
          message = '編集値を実行中の画面に保持しました。業務データは未保存です。';
      }
    } catch (error) {
      if (this.stopped || this.terminalHostFailure || isTerminalHostError(error)) throw error;
      // XF110 and SubList script/read exceptions explicitly roll back the shared transaction.
      this.rollback();
      const message = error instanceof Error ? error.message : String(error);
      const readError = error instanceof SelectionReadError;
      const afterWrite = error instanceof BatchAfterWriteError;
      // The exception belongs to the diagnostic log, not the business Map,
      // including failures in SubList CHECK/UPDATE and routed prompts.
      const errorKeys = { RETURN_CODE: '99' };
      this.selectionRules?.mergeReturnMap(errorKeys);
      const snapshot = readError ? error.snapshot : undefined;
      if (snapshot) capture(snapshot.graph);
      const maps = snapshot ?? closeMaps();
      this.recordExceptionDiagnostic(message);
      return {
        parameters: maps.parameters,
        returnMap:
          snapshot || this.selectionRules ? maps.returnMap : { ...maps.returnMap, ...errorKeys },
        normalErrorReturn: true,
        ...(afterWrite
          ? {}
          : readError || isRuleBodyError(error)
            ? { caughtScriptError: message }
            : { childError: message }),
      };
    } finally {
      try {
        this.closeSelectionRules();
      } finally {
        Object.assign(this, outer);
        this.batchFrame = parentFrame;
      }
    }
  }

  private sortBatch(frame: BatchNavigation, parameters: RecordValues) {
    if (!frame.sort || !this.selectionPage) return;
    const all = this.selectionAllPage ?? this.selectionPage;
    const records = orderApplicationRows(
      this.db,
      frame.fn.id,
      {
        ...this.selectionLastQuery,
        parameters: JSON.stringify(parameters),
        sort: frame.sort.source,
        direction: frame.sort.direction,
      },
      all.records,
    );
    if (this.selectionAllPage) this.selectionAllPage = { ...all, records };
    this.selectionPage = {
      ...this.selectionPage,
      records: this.selectionAllPage ? records.slice(0, 50) : records,
      offset: 0,
    };
    for (const [index, row] of records.entries())
      this.offeredOrder.set(batchRowKey(row.key), index);
    for (const row of this.selectionPage.records)
      this.offered.set(batchRowKey(row.key), structuredClone(row));
    frame.selected = [];
  }

  private async aggregate(
    functionId: string,
    parameters: ScriptParameters,
    depth: number,
    transfer: MapTransfer | undefined,
    capture: (graph: MapTransfer) => void,
  ) {
    const rules = new RuleExecution(this.db, this.document, functionId, parameters, transfer);
    rules.onGeneratedReadFailure = (message) => this.appendLog(message);
    const boundary = this.boundary();
    const parentGraph = this.graphOwner;
    this.graphOwner = rules;
    let frame: AggregateFrame | undefined;
    let editBoundary: Boundary | undefined;
    const finishEdit = (rollback = false) => {
      if (editBoundary) this.endBoundary(editBoundary, rollback);
    };
    let draft: ExecutionReply['aggregate'];
    let closing = false;
    let closeMessage = '';
    let message = '';
    let closingGraph: MapTransfer | undefined;
    let deleteFinalizationStarted = false;
    // A DELETE BD veto leaves isClosing set without closing (:1919–1947).
    // Re-offer the diagnostic and let only explicit close finish the owner.
    let closingAfterDeleteVeto = false;
    const ordinaryCancel = () => closing && !closingAfterDeleteVeto;
    const propagateTerminal = (error: unknown) => {
      this.rememberHostFailure(error);
      if (this.terminalHostFailure) throw this.terminalHostFailure;
    };
    const cleanup = (work: () => void) => {
      try {
        work();
      } catch (error) {
        propagateTerminal(error);
        throw error;
      }
    };
    const closedResult = (code?: string, extra: ScriptParameters = {}) => {
      const serialization = this.boundary();
      const endPreview = beginTransactionPreview(this.db);
      this.previewDepth++;
      try {
        const result = {
          parameters: rules.parameterMap(),
          returnMap: validateReturnMap({ ...rules.returnMap(), ...extra }, functionId),
        };
        if (code !== undefined) result.returnMap.RETURN_CODE = code;
        const graph = rules.mapGraph();
        frame?.refreshOffer();
        if (draft) draft = frame!.restoreDraft(draft);
        closingGraph = graph;
        return result;
      } finally {
        this.previewDepth--;
        endPreview();
        this.endBoundary(serialization, true);
      }
    };
    const cancelledResult = (discardRead = false) => {
      const result = closedResult();
      if (closeMessage) this.appendLog(closeMessage);
      // An entry read is noncommitting, so a nested caller still owns its SQL.
      // A cancelled edit/BC/reload discards the owner's tail, not its checkpoints.
      finishEdit(true);
      this.endBoundary(boundary, !depth || discardRead || frame !== undefined);
      return result;
    };
    try {
      await rules.enableAsync(
        (input) => {
          if (input.action === 'cancel') {
            closing = true;
            closeMessage = String(input.args[0] ?? '');
            return Promise.resolve(null);
          }
          return this.control(input, depth, functionId);
        },
        () => this.markWrite(),
        (text) => this.scriptProcessLog(text),
      );
      rules.mergeReturnMap({ RETURN_CODE: '21' });
      const fn = this.document.functions.find((item) => item.id === functionId)!;
      const table = this.document.tables.find((item) => item.id === fn.table)!;
      const keys = fn.headerKeys.length
        ? fn.headerKeys
        : table.keys.find((key) => key.type === 'PK')!.fields;
      const key: RecordValues = {};
      for (const id of keys) {
        const value = parameters[id] ?? parameters[table.id + '.' + id];
        if (value == null) continue;
        if (!isLongTransfer(value) && !['string', 'number', 'boolean'].includes(typeof value))
          throw new StorageError('見出しキーを指定してください: ' + id, 422);
        const text = isLongTransfer(value) ? value.$xteaLong : String(value);
        const field = table.fields.find((item) => item.id === id)!;
        if (!missingReferenceValue(field, text)) key[id] = text;
      }
      const keyInputRequired = keys.some((id) => key[id] == null);
      let ownsKeyInputMap = false;
      let keyInputValues: RecordValues = {};
      let keyMessage = '編集する見出しのキーを指定してください。';
      let snapshot: Awaited<ReturnType<typeof loadAggregateAsync>>;
      for (;;) {
        // A correctable/not-found read cannot reopen key input after its rule
        // has cancelled the owner, even when that rule suspended in a child.
        if (closing) return cancelledResult();
        if (keyInputRequired) {
          // XF310:10267–10280 clears the reusable dialog Map, not the borrowed
          // caller Map. Controls keep their values when a failed read re-shows it.
          if (ownsKeyInputMap) rules.clearOwnedParameters();
          const supplied = await this.dialog({
            kind: 'input',
            title: fn.name + '・見出しキー',
            message: keyMessage,
            options: [],
            fields: keys.map((id) => {
              const field = table.fields.find((item) => item.id === id)!;
              return {
                key: id,
                caption: field.name,
                type:
                  field.type === 'DATE'
                    ? ('DATE' as const)
                    : ['INTEGER', 'SMALLINT', 'BIGINT', 'DECIMAL', 'NUMERIC'].includes(field.type)
                      ? ('NUMERIC' as const)
                      : ('ALPHA' as const),
                area: 0,
                editable: true,
                size: field.size,
                decimal: field.scale,
                value: keyInputValues[id] ?? '',
                comment: '',
                items: [],
              };
            }),
          });
          this.guard();
          if (supplied.cancel) {
            // requestKeyValues returns its own empty Map even on cancel (:1194–1200).
            if (!ownsKeyInputMap) rules.rebindParameters({});
            const result = closedResult('01');
            this.endBoundary(boundary, true);
            return result;
          }
          for (const id of keys) key[id] = String(supplied.values[id] ?? '');
          keyInputValues = { ...key };
          // The native dialog does not return until every key is accepted
          // (:10193–10204). A blank attempt must not alter RETURN or borrowed args.
          if (
            keys.some((id) =>
              missingReferenceValue(
                table.fields.find((field) => field.id === id)!,
                key[id],
              ),
            )
          ) {
            keyMessage = '見出しのキーを入力してください。';
            continue;
          }
          // XF310:1194 rebinds exactly as XF300:1294. The existing graph-return
          // guards preserve caller Map identity while still restoring shared nodes.
          if (ownsKeyInputMap) rules.putEnteredKeys(key);
          else {
            rules.rebindParameters(key);
            ownsKeyInputMap = true;
          }
          // execute copied original arguments to RETURN (:352); input adds keys
          // there (:1201), without copying those arguments into the dialog Map.
          rules.mergeReturnMap(key);
        }
        const emptyKey = keys.some((id) =>
          missingReferenceValue(
            table.fields.find((field) => field.id === id)!,
            key[id],
          ),
        );
        try {
          if (emptyKey) throw new StorageError('見出しのキーを入力してください。', 422);
          snapshot = await loadAggregateAsync(
            this.db,
            rules,
            functionId,
            key,
            undefined,
            () => closing,
          );
          break;
        } catch (error) {
          if (
            closing &&
            error instanceof StorageError &&
            error.status === 404 &&
            !isTerminalHostError(error)
          )
            return cancelledResult(true);
          if (error instanceof StorageError && error.status === 404 && !keyInputRequired) {
            const result = closedResult('01');
            this.endBoundary(boundary, true);
            return result;
          }
          if (
            keyInputRequired &&
            error instanceof StorageError &&
            (error.status === 404 ||
              (error.status === 422 && (emptyKey || keys.includes(error.field ?? ''))))
          ) {
            keyMessage = error.message;
            continue;
          }
          throw error;
        }
      }
      if (closing) return cancelledResult();
      message = rules.consumeInitialMessage() ?? '';
      frame = new AggregateFrame(this.db, functionId, key, { rules, snapshot });
      if (!depth && this.state.functionId === functionId)
        this.state.aggregateKey = structuredClone(key);
      // Parameter serialization can execute arbitrary guest getters. Capture it
      // only on acknowledged turns, never to publish a prepare/discard response.
      let cachedControls:
        | {
            parameters: ScriptParameters;
            operations: ReturnType<typeof aggregateOperations>;
            buttons: ReturnType<typeof aggregateButtons>;
          }
        | undefined;
      const reconcileControls = () =>
        rules.projectOffer(() => {
          try {
            const parameters = rules.parameterMap();
            cachedControls = {
              parameters,
              operations: aggregateOperations(this.document, fn, parameters),
              buttons: aggregateButtons(this.document, fn, parameters),
            };
          } finally {
            // Keep calculated field state with its consumed flags, but never
            // retain SQL from serializing the Web offer.
            frame!.refreshOffer();
            if (draft) draft = frame!.restoreDraft(draft);
          }
        });
      reconcileControls();
      // Pending entry-read SQL is part of the caller's transaction (48).
      // The editable screen owns a separate rollback boundary, rebased on commits.
      editBoundary = this.boundary();
      for (;;) {
        // Keep the existing ordinary-cancel behavior outside the DELETE-veto path.
        if (ordinaryCancel()) return cancelledResult();
        const choices = applicationFieldOptions(this.db, functionId);
        const addition = aggregateRowAddition(frame);
        const offered = { ...frame.restore(), rowAddition: addition.state() };
        this.parkAggregate(depth);
        const reply = await this.dialog({
          kind: 'aggregate',
          functionId,
          title: fn.name,
          message,
          options: [],
          fields: [],
          snapshot: offered,
          operations:
            frame.membership === undefined
              ? { save: false, check: false, add: false, remove: false, delete: false }
              : { ...cachedControls!.operations },
          buttons: structuredClone(cachedControls!.buttons),
          choices,
          input: draft,
          previews: Object.fromEntries([...frame.rowPreviews].map(([id, row]) => [id, row.offer])),
          previewIntent: frame.rowPreviewIntent,
          closingAfterDeleteVeto: closingAfterDeleteVeto || undefined,
        });
        this.aggregateParked = false;
        this.guard();
        const scriptFreeIntent =
          !reply.cancel &&
          ['aggregateRowPrepare', 'aggregateRowDiscard'].includes(reply.action ?? '');
        if (!['aggregateRowDiscard', 'aggregateRow'].includes(reply.action ?? ''))
          frame.finishRowPreview();
        if (reply.cancel) {
          // XF310 window close retains the current code; MENU adds only its route.
          const result = closedResult(
            undefined,
            reply.source === 'MENU' ? { RETURN_TO: 'MENU' } : {},
          );
          finishEdit(true);
          this.endBoundary(boundary, !depth);
          return result;
        }
        if (reply.aggregate) draft = structuredClone(reply.aggregate);
        const published = !depth ? this.readPublishedSession?.() : undefined;
        if (published && !isDeepStrictEqual(structuredClone(published), this.checkpoint)) {
          if (reply.action !== 'aggregateReload' || this.dirty) {
            message = 'セッションが別の処理で変更されました。一括編集画面を読み直してください。';
            continue;
          }
          Object.assign(this.session, structuredClone(published));
          this.checkpoint = structuredClone(published);
          this.sessionCheckpointRevision++;
          this.adoptPublishedSession?.(published);
          for (const open of this.boundaries) open.session = structuredClone(published);
        }
        const attempt = this.boundary();
        const manualAdmission =
          reply.action === 'aggregateRow' && !frame.rowPreviews.get(reply.row!.rowId)?.initialized;
        const check =
          reply.action === 'check' ||
          reply.action === 'aggregateRow' ||
          reply.action === 'aggregateRowPrepare' ||
          reply.action === 'aggregateRowDiscard' ||
          (reply.action === 'aggregateAddition' &&
            !['call', 'prompt'].includes(reply.aggregateAddition?.action ?? ''));
        const failedBefore = this.failedChild;
        const reportPreviewBefore = this.reportPreviewGeneration;
        let endRejectedWriteTail: (() => void) | undefined;
        let headerVetoed = false;
        const keepAdmissionSql = manualAdmission || reply.aggregateAddition?.action === 'select';
        let endPreview = check
          ? beginTransactionPreview(this.db, keepAdmissionSql ? 'reversible' : 'mirror')
          : undefined;
        let endMappedPreview: ((restore?: boolean) => void) | undefined;
        const finishPreview = () => {
          if (!endPreview) return;
          const dispose = endPreview;
          endPreview = undefined;
          this.previewDepth--;
          dispose();
        };
        if (check) this.previewDepth++;
        let removalRow: Boundary | undefined;
        let automaticRemovalCheck = false;
        let removalCheckpointed = false;
        const ownsRemovalCheckpoint = () =>
          reply.action === 'check' &&
          this.previewDepth === 1 &&
          !TableEvaluators.inOperation(this.db);
        const endRemovalRow = (rollback: boolean) => {
          if (!removalRow) return;
          if (this.removalCheckpointPreview === removalRow)
            this.removalCheckpointPreview = undefined;
          this.endBoundary(removalRow, rollback);
          removalRow = undefined;
        };
        const removalWrites: { invalidate: () => void; commits: number }[] = [];
        const removalTurn = {
          checkpointChanges: () => attempt.sqlCheckpoint,
          onWrite: (invalidate: () => void) => {
            removalWrites.push({ invalidate, commits: this.state.commits });
            if (!ownsRemovalCheckpoint() || closing || this.stopped) return;
            // XF310 queues and checkpoints each removal gesture separately.
            // Only the host may checkpoint the row. Guest CHECK remains dry.
            endPreview?.();
            this.previewDepth--;
            try {
              this.commit();
              removalCheckpointed = true;
            } finally {
              endPreview = beginTransactionPreview(this.db);
              this.previewDepth++;
            }
          },
          beforeRow: () => {
            if (!check) return;
            removalRow = this.boundary();
            if (ownsRemovalCheckpoint()) this.removalCheckpointPreview = removalRow;
          },
          beforeAutomaticCheck: () => {
            automaticRemovalCheck = true;
          },
          afterRow: (admitted: boolean) => {
            automaticRemovalCheck = false;
            endRemovalRow(!admitted);
          },
        };
        const endAttempt = (rollback: boolean) => {
          endRemovalRow(true);
          this.endBoundary(attempt, rollback);
          if (rollback)
            for (const effect of removalWrites)
              if (effect.commits === this.state.commits) effect.invalidate();
        };
        let reconciliationAttempted = false;
        let beforeUpdateFault: RuleScriptError | undefined;
        let checkHeaderFailed = false;
        let stopFaultPreview: (() => void) | undefined;
        const isOrdinaryScriptFault = (error: unknown): error is RuleScriptError =>
          isRuleBodyError(error) &&
          !this.terminalHostFailure &&
          !isTerminalHostError(error) &&
          this.failedChild === failedBefore;
        const onBeforeUpdateFault = (error: unknown) => {
          if (checkHeaderFailed || !isOrdinaryScriptFault(error)) throw error;
          beforeUpdateFault ??= error;
          // Native continues the action after the BU handler with closing set.
          // Run the remaining events, but no tail checkpoint may commit failed work.
          stopFaultPreview ??= beginTransactionPreview(this.db);
        };
        const finishWriteClose = (code?: string, cancellation = false, rollbackCheck = false) => {
          let result: ReturnType<typeof closedResult>;
          try {
            result = closedResult(cancellation ? undefined : code);
            // UPDATE stamps the ordinary cancel code, not a deliberately adopted tail.
            if (cancellation && code === '20' && result.returnMap.RETURN_CODE === '21')
              result.returnMap.RETURN_CODE = '20';
          } catch (error) {
            // A terminal return cannot fall back to a fresh 99 if a live Map
            // accessor or validation fails while materializing the result.
            this.terminalHostFailure ??= terminalHostError(error);
            throw this.terminalHostFailure;
          }
          if (closeMessage) this.appendLog(closeMessage);
          endAttempt(true);
          finishEdit(true);
          this.endBoundary(boundary, true);
          // The CHECK turn is already discarded. Leave its preview before
          // rolling back the shared pending work; an enclosing preview still owns its boundary.
          if (rollbackCheck) finishPreview();
          if (
            !cancellation &&
            (!check || (rollbackCheck && !this.previewDepth)) &&
            !TableEvaluators.inOperation(this.db) &&
            !isTransactionCheckpointProhibited(this.db)
          )
            this.rollback();
          return result;
        };
        // CALL_TO_ADD invokes returnTo before mapping, but native execution still
        // finishes mapped-row BC (which may itself suspend) after closing the screen.
        let additionRoute: string | undefined;
        let exportingRoutedClose = false;
        const finishAttempt = (rollback = false, recovery?: () => void, finalize?: () => void) => {
          // Failed SAVE/prompt and external-addition recovery also need dry
          // numbering. Only the actual external child may commit/reserve.
          const endRecoveryPreview =
            rollback && !check && !scriptFreeIntent ? beginTransactionPreview(this.db) : undefined;
          if (endRecoveryPreview) this.previewDepth++;
          try {
            recovery?.();
            if (!reconciliationAttempted) {
              reconciliationAttempted = true;
              if (!scriptFreeIntent) reconcileControls();
              else if (draft) draft = frame!.restoreDraft(draft);
            } else if (recovery) {
              // A prompt may add its diagnostic after a serialization failure.
              // Reconcile those fields, but never retry the throwing serializer.
              frame!.refreshOffer();
              if (draft) draft = frame!.restoreDraft(draft);
            }
            // Terminal Map capture/validation must include reconciliation getters,
            // while both the action and invocation still own their rollback boundaries.
            finalize?.();
            if (!rollback) {
              // Undo only the counter columns while the attempt still owns
              // rollback; publish the admitted business SQL only afterwards.
              if (keepAdmissionSql) endPreview?.(true);
              endMappedPreview?.(true);
            }
            endAttempt(rollback);
          } finally {
            if (endRecoveryPreview) this.previewDepth--;
            endRecoveryPreview?.();
          }
        };
        try {
          if (reply.action === 'aggregateReload') {
            const detailTable = this.document.tables.find(
              (item) => item.id === fn.details[0]!.table,
            )!;
            const endRetention = rules.retainReadScopes(
              frame.snapshot.rows.map((row) => ({ table: detailTable, scope: row.values })),
            );
            let refreshed;
            try {
              refreshed = await loadAggregateAsync(
                this.db,
                rules,
                functionId,
                key,
                frame.snapshot.header.values,
                () => closing,
              );
            } finally {
              endRetention();
            }
            if (closing) {
              finishAttempt();
              return cancelledResult();
            }
            frame = new AggregateFrame(this.db, functionId, key, { rules, snapshot: refreshed });
            draft = undefined;
            finishAttempt();
            message = '';
            continue;
          }
          if (reply.action === 'prompt') {
            const input = reply.aggregate!;
            validateAggregateAdditionDraft(frame, input);
            const detail = fn.details[0]!;
            const targetTable =
              reply.aggregatePromptRow === undefined
                ? table
                : this.document.tables.find((table) => table.id === detail.table)!;
            const field = (
              reply.aggregatePromptRow === undefined ? fn.fields : detail.columns
            ).find((field) => field.source === reply.source)!;
            const row =
              reply.aggregatePromptRow === undefined
                ? undefined
                : input.rows[reply.aggregatePromptRow]!;
            const original = row
              ? row.operation === 'create'
                ? frame.rowPreviews.get(row.rowId!)?.offer
                : frame.offer.rows.find((item) => this.rowKey(item.key) === this.rowKey(row.key!))
              : frame.offer.header;
            const scope = row
              ? row.operation === 'create'
                ? frame.rowPreviews.get(row.rowId!)?.scope
                : frame.snapshot.rows.find(
                    (item) => this.rowKey(item.key) === this.rowKey(row.key!),
                  )?.values
              : frame.snapshot.header.values;
            if (!scope || !original)
              throw new StorageError('表示されたプロンプト対象を読み直してください。', 409);
            const state = original.fieldStates?.[field.source];
            if (state?.enabled === false || state?.editable === false)
              throw new StorageError('このプロンプト項目は無効です。', 422);
            const headerInput = {
              ...Object.fromEntries(
                table.fields.map((field) => [
                  field.id,
                  frame!.offer.header.values[table.id + '.' + field.id] ?? null,
                ]),
              ),
              ...input.header,
            };
            const values = {
              ...Object.fromEntries(
                targetTable.fields.map((field) => [
                  field.id,
                  original.values[targetTable.id + '.' + field.id] ?? null,
                ]),
              ),
              ...(row?.values ?? input.header),
            };
            if (row) rules.applyInput(table, headerInput, frame.snapshot.header.values);
            rules.applyInput(targetTable, values, scope);
            const call = promptCall(field.options)!;
            const target = recordPromptFunction(this.document, call);
            try {
              const parameters = {
                ...promptParameters(call, (source) => {
                  // XF310:6518–6524 overlays the header's data sources on the row
                  // before PUT. Read the overlay without mutating independently owned row cells.
                  const headerField = row ? sourceField(this.document, table, source) : undefined;
                  if (headerField && Object.hasOwn(frame!.offer.header.values, source))
                    return headerField.reference
                      ? frame!.offer.header.values[source]
                      : headerInput[headerField.field.id];
                  const resolved = sourceField(this.document, targetTable, source);
                  if (resolved)
                    return resolved.reference ? original.values[source] : values[resolved.field.id];
                  return headerField
                    ? headerField.reference
                      ? frame!.offer.header.values[source]
                      : headerInput[headerField.field.id]
                    : undefined;
                }),
                RETURN_TO: functionId,
              };
              const child = await this.invoke(target.id, parameters, depth + 1);
              this.guard();
              if (this.failedChild !== failedBefore)
                throw new Error(
                  String(child.returnMap.RETURN_MESSAGE ?? '候補の呼出に失敗しました。'),
                );
              // XF310.returnTo:1057–1066 routes using the caller's map, just as XF100.
              const routed = xf100ReturnTo(
                functionId,
                rules.returnMap(),
                child.returnMap.RETURN_TO,
              );
              rules.routeReturnTo(child.returnMap.RETURN_TO);
              if (routed.close) {
                // returnTo changes only routing, not the caller's typed code.
                // Once closed, a malformed final Map is terminal, not a prompt error.
                exportingRoutedClose = true;
                const result = closedResult();
                finishAttempt(true);
                finishEdit(true);
                this.endBoundary(boundary, true);
                return result;
              }
              const mapped = promptResult(call, child.returnMap, this.document, target, '00');
              const linked = detailKeyMapping(
                table,
                this.document.tables.find((table) => table.id === detail.table)!,
                detail,
              );
              const locked = row
                ? row.operation === 'create'
                  ? linked.map((pair) => pair.detail)
                  : [...primaryKey(targetTable), ...linked.map((pair) => pair.detail)]
                : [...primaryKey(table), ...linked.map((pair) => pair.header)];
              const changed = applyFormPrompt(this.document, targetTable, values, mapped, locked);
              for (const [source, value] of Object.entries(changed))
                if (sourceField(this.document, targetTable, source)?.reference)
                  scope[source] = value;
              const local = Object.fromEntries(
                Object.entries(changed).filter(([id]) =>
                  targetTable.fields.some((field) => field.id === id),
                ),
              );
              if (row) row.values = local;
              else input.header = local;
              rules.clearErrors(
                scope,
                row ? table.fields.map((field) => table.id + '.' + field.id) : [],
              );
              rules.applyInput(targetTable, local, scope);
              frame.refreshOffer();
              draft = input;
              finishAttempt();
              message = '';
            } catch (error) {
              propagateTerminal(error);
              if (this.stopped || exportingRoutedClose) throw error;
              this.failedChild = failedBefore;
              draft = input;
              finishAttempt(true, () => {
                rules.clearErrors(
                  scope,
                  row ? table.fields.map((field) => table.id + '.' + field.id) : [],
                );
                rules.setFieldError(
                  scope,
                  field.source,
                  error instanceof Error ? error.message : String(error),
                );
              });
              message = '';
            }
            continue;
          }
          if (reply.action === 'aggregateAddition') {
            const operation = reply.aggregateAddition!;
            const acceptDraft = (input: AggregateAdditionDraft) => {
              draft = { ...addition.frame.restore(), key, header: input.header, rows: input.rows };
            };
            if (operation.action === 'prompt' && !operation.filter) acceptDraft(operation.draft);
            let state;
            if (operation.action === 'list') state = await addition.list(operation);
            else if (operation.action === 'select') state = await addition.select(operation);
            else if (operation.action === 'cancel') state = addition.cancel(operation.offerId);
            else if (operation.action === 'prompt') {
              const call = await addition.preparePrompt(operation);
              const child = await this.invoke(call.functionId, call.parameters, depth + 1);
              this.guard();
              if (this.failedChild !== failedBefore)
                throw new StorageError(
                  String(child.returnMap.RETURN_MESSAGE ?? '候補の呼出に失敗しました。'),
                  422,
                );
              state = await addition.completePrompt(child.returnMap);
              if (state.returnTo) {
                additionRoute = state.returnTo;
                if (additionRoute === 'MENU') rules.mergeReturnMap({ RETURN_TO: 'MENU' });
              }
            } else if (operation.action === 'call') {
              const call = addition.prepareCall(operation.button, operation.draft);
              acceptDraft(operation.draft);
              let child: Awaited<ReturnType<typeof this.invoke>>;
              try {
                child = await this.invoke(call.functionId, call.parameters, depth + 1);
                this.guard();
                if (this.failedChild !== failedBefore)
                  throw new StorageError(
                    String(child.returnMap.RETURN_MESSAGE ?? '子の処理が失敗しました。'),
                    422,
                  );
              } catch (error) {
                propagateTerminal(error);
                if (this.stopped || error instanceof StorageError) throw error;
                throw new StorageError(error instanceof Error ? error.message : String(error), 422);
              }
              const route = String(child.returnMap.RETURN_TO ?? '');
              if (route) {
                if (route !== functionId) additionRoute = route;
                rules.routeReturnTo(route);
              }
              // Only the real child may checkpoint. Keep admitted BC business
              // SQL, but never materialize a provisional counter in that tail.
              endMappedPreview = beginTransactionPreview(this.db, 'reversible');
              this.previewDepth++;
              try {
                // The owner consumed RETURN_TO above, including native empty/no target.
                // The staging adapter must not re-reject a handled destination.
                state = await addition.complete(call.action, {
                  ...child.returnMap,
                  RETURN_TO: functionId,
                });
              } finally {
                this.previewDepth--;
              }
            } else throw new StorageError('共通行追加では返信の二重受取はできません。', 422);
            if (state.draft)
              draft = {
                ...frame.restore(),
                key,
                header: state.draft.header,
                rows: state.draft.rows,
              };
            const closes = ordinaryCancel();
            finishAttempt(closes || !['select', 'call'].includes(operation.action));
            if (closes) return cancelledResult();
            if (additionRoute) {
              exportingRoutedClose = true;
              const result = closedResult();
              finishEdit(true);
              this.endBoundary(boundary, true);
              return result;
            }
            message = '';
            continue;
          }
          if (reply.action === 'aggregateRowPrepare') {
            const row = reply.row!;
            frame.prepareRowPreview({
              ...row,
              header: row.header ?? draft?.header,
              offerRevision: row.offerRevision ?? reply.aggregate?.offerRevision,
            });
            finishAttempt(true);
            message = '';
            continue;
          }
          if (reply.action === 'aggregateRowDiscard') {
            if (!reply.row || !reply.aggregate)
              throw new StorageError('破棄する行の確認と最新の入力が必要です。', 422);
            frame.discardRowPreview(reply.row.rowId, reply.row.version);
            const previous = frame.rowPreviews.get(reply.row.rowId);
            if (previous) addition.observePreview(reply.row.rowId, previous.offer);
            finishAttempt(true);
            message = '';
            continue;
          }
          if (reply.action === 'aggregateRow') {
            const row = reply.row!;
            const previousVersion = frame.rowPreviews.get(row.rowId)?.version ?? -1;
            const offerRevision = frame.acceptRowPreview({
              ...row,
              header: row.header ?? draft?.header,
              offerRevision: row.offerRevision ?? reply.aggregate?.offerRevision,
            });
            const preview = await frame.previewRowAsync(
              row.rowId,
              row.version,
              row.values,
              row.header ?? draft?.header,
              offerRevision,
              draft?.rows,
            );
            if (row.version > previousVersion) addition.observePreview(row.rowId, preview);
            finishAttempt(!manualAdmission || closing);
            message = '';
            continue;
          }
          const deleting = reply.action === 'delete';
          attempt.sqlCheckpoint = aggregateSqlChanges(this.db);
          if (deleting) {
            const confirmation = await this.dialog({
              kind: 'option',
              title: '見出し削除の確認',
              message: '削除予定の明細と見出しを削除しますか？残る参照がある場合は削除できません。',
              options: ['削除する', '削除しない'],
              fields: [],
            });
            if (confirmation.cancel || confirmation.choice !== 0) {
              finishAttempt(true);
              message = '削除を取り消しました。';
              continue;
            }
            await frame.deleteAsync(reply.aggregate!, () => {
              headerVetoed = true;
              if (
                !this.stopped &&
                !this.previewDepth &&
                !TableEvaluators.inOperation(this.db) &&
                !isTransactionCheckpointProhibited(this.db)
              ) {
                // XF310 header BD refusal rolls back the shared Session,
                // including earlier pending parent writes, but keeps real child
                // checkpoints. Rebase before any guest recovery can throw.
                this.rollback();
              }
            });
          }
          let publishCheck = false;
          if (!deleting) {
            const result = await frame.writeAsync(reply.aggregate!, check, {
              // SAVE also needs the explicit-commit watermark so a retry
              // does not replay BD whose SQL was already checkpointed.
              removalTurn: reply.aggregate!.rows.some((row) => row.operation === 'delete')
                ? removalTurn
                : undefined,
              onBeforeUpdateFault: check ? undefined : onBeforeUpdateFault,
              onCheckHeaderFault: (error, restoreNumbers) => {
                // The removal boundary already owns this automatic CHECK and
                // can refuse just its row without closing the retained editor.
                if (automaticRemovalCheck || !isOrdinaryScriptFault(error) || this.stopped)
                  throw error;
                // Leave the numbering/preview stack in order before rolling back
                // and rebasing the still-live edit and caller savepoints.
                restoreNumbers();
                endRemovalRow(true);
                finishPreview();
                if (
                  !this.previewDepth &&
                  !TableEvaluators.inOperation(this.db) &&
                  !isTransactionCheckpointProhibited(this.db)
                )
                  this.rollback();
                endPreview = beginTransactionPreview(this.db);
                this.previewDepth++;
                this.recordExceptionDiagnostic(error.message);
                rules.mergeReturnMap({ RETURN_CODE: '99' });
                checkHeaderFailed = closing = true;
              },
              hasPendingCallerWrite: () => depth > 0 && boundary.dirty,
              rollbackConstraint: (error) => {
                // The generated statement was rejected. Discard preceding
                // work, then let remaining detail/AU phases run without a checkpoint.
                endRejectedWriteTail?.();
                this.rollback();
                this.recordExceptionDiagnostic(error.message);
                endRejectedWriteTail = beginRejectedWriteTail(this.db);
                rules.mergeReturnMap({ RETURN_CODE: '99' });
              },
            });
            publishCheck = result.publishCheck;
            if (result.rejectionCode) {
              rules.mergeReturnMap({ RETURN_CODE: result.rejectionCode });
              const returned = closedResult();
              finishAttempt(true);
              endRejectedWriteTail?.();
              endRejectedWriteTail = undefined;
              finishEdit(true);
              this.endBoundary(boundary, true);
              this.rollback();
              return { ...returned, normalErrorReturn: true };
            }
          }
          if (checkHeaderFailed) return finishWriteClose('99', false, true);
          if (beforeUpdateFault) {
            this.recordExceptionDiagnostic(beforeUpdateFault.message);
            stopFaultPreview?.();
            return finishWriteClose('20');
          }
          // Confirmed DELETE commits with the native deleted flag even if a
          // detail AD or header BD/AD rule has already requested close.
          if (closing && !deleting) return finishWriteClose(!check ? '20' : undefined, true);
          if (closing && closeMessage) this.appendLog(closeMessage);
          if (check) {
            if (
              publishCheck &&
              !removalCheckpointed &&
              this.previewDepth === 1 &&
              this.reportPreviewGeneration === reportPreviewBefore &&
              !TableEvaluators.inOperation(this.db)
            ) {
              // A normal CHECK (including a live Map99) publishes the work of
              // its actual rule program, not SQL performed by recovery getters.
              const recovery = this.boundary();
              try {
                reconciliationAttempted = true;
                reconcileControls();
              } finally {
                this.endBoundary(recovery, true);
              }
              if (closing) {
                finishAttempt(true);
                return cancelledResult();
              }
              finishPreview();
              this.commit();
              finishAttempt();
            } else finishAttempt(true);
            message = '入力内容を確認しました。まだ保存していません。';
            continue;
          }
          // XF310:1074–1082 dereferences the adopted code before stamping30.
          // Validate before the destructive checkpoint instead of repairing a missing/null code.
          // Header DELETE explicitly commits (:1934), even when the script retained99.
          if (deleting) exportingRoutedClose = true;
          let returned: ScriptParameters;
          let graph: MapTransfer;
          let finalParameters: ScriptParameters;
          if (deleting) {
            deleteFinalizationStarted = true;
            rules.prepareDeleteReturn();
            let snapshot: ReturnType<RuleExecution['finalizeDeleteReturn']> | undefined;
            finishAttempt(false, undefined, () => {
              snapshot = rules.finalizeDeleteReturn();
              validateReturnMap(snapshot.returnMap, functionId);
            });
            returned = snapshot!.returnMap;
            graph = snapshot!.graph;
            finalParameters = snapshot!.parameters;
          } else {
            returned = { ...rules.returnMap(), RETURN_CODE: '20' };
            graph = this.captureBeforeCheckpoint(rules);
            finishAttempt();
            finalParameters = cachedControls!.parameters;
          }
          // SAVE leaves the loop, so it also needs the post-reconciliation guard
          // before releasing its cancellation boundary or sharing a checkpoint.
          if (closing && !deleting) return cancelledResult();
          closingGraph = graph;
          finishEdit();
          this.endBoundary(boundary);
          // XF310 update and ordinary child saves use the shared Session checkpoint,
          // rebasing every suspended parent rather than deferring the child's save.
          if (deleting) {
            validateReturnMap(returned, functionId);
            if (!TableEvaluators.inOperation(this.db)) this.commit();
          } else {
            this.commitReturn(returned, functionId);
            if (!depth) this.state.aggregateSaved = true;
          }
          return { parameters: finalParameters, returnMap: returned };
        } catch (error) {
          propagateTerminal(error);
          if (endRejectedWriteTail) throw terminalHostError(error);
          if (this.stopped || exportingRoutedClose) throw error;
          if (
            removalRow &&
            automaticRemovalCheck &&
            !ordinaryCancel() &&
            isOrdinaryScriptFault(error)
          ) {
            // Automatic CHECK is still inside this removal's admission savepoint.
            // A fault refuses this gesture, not the retained owner or earlier rows.
            endAttempt(true);
            message = error.message;
            continue;
          }
          if (
            ordinaryCancel() &&
            isOrdinaryScriptFault(error) &&
            (reply.action === 'aggregateRow' || reply.action === 'aggregateAddition')
          ) {
            // A fault after BC has already closed cannot replace the live
            // cancellation Map. Host refusals escaped above and stay terminal.
            this.recordExceptionDiagnostic(error.message);
            endAttempt(true);
            return cancelledResult();
          }
          if (
            (isOrdinaryScriptFault(error) || error instanceof AggregateStorageWriteError) &&
            (reply.action === 'save' ||
              reply.action === 'delete' ||
              reply.action === 'check' ||
              reply.action === 'aggregateRow' ||
              reply.action === 'aggregateAddition')
          ) {
            this.recordExceptionDiagnostic(error.message);
            return finishWriteClose('99', false, checkHeaderFailed);
          }
          if (!(error instanceof StorageError) || ![422, 409].includes(error.status)) throw error;
          if (checkHeaderFailed) return finishWriteClose('99', false, true);
          if (beforeUpdateFault) {
            this.recordExceptionDiagnostic(beforeUpdateFault.message);
            stopFaultPreview?.();
            return finishWriteClose('20');
          }
          this.failedChild = failedBefore;
          message = error.message;
          try {
            finishAttempt(true);
          } catch (recoveryError) {
            propagateTerminal(recoveryError);
            if (
              this.stopped ||
              !(recoveryError instanceof StorageError) ||
              ![422, 409].includes(recoveryError.status)
            )
              throw recoveryError;
            message += '\n' + recoveryError.message;
          }
          if (closing && headerVetoed) closingAfterDeleteVeto = true;
          if (ordinaryCancel() || additionRoute) {
            // A recoverable BC/mapping error cannot reopen an ordinarily cancelled owner.
            this.appendLog(message);
            if (ordinaryCancel()) return cancelledResult();
            const result = closedResult();
            finishEdit(true);
            this.endBoundary(boundary, true);
            return result;
          }
        } finally {
          cleanup(() => {
            try {
              endAttempt(true);
            } finally {
              stopFaultPreview?.();
              endMappedPreview?.();
              finishPreview();
              endRejectedWriteTail?.();
            }
          });
        }
      }
    } catch (error) {
      propagateTerminal(error);
      throw error;
    } finally {
      cleanup(() => {
        this.aggregateParked = false;
        const recoveringGraph =
          !closingGraph && !deleteFinalizationStarted && !this.terminalHostFailure;
        const endPreview = recoveringGraph ? beginTransactionPreview(this.db) : undefined;
        if (endPreview) this.previewDepth++;
        try {
          // An unfinished DELETE or terminal failure has no graph to publish.
          // Do not invoke guest getters while unwinding that failure.
          if (recoveringGraph) capture(rules.mapGraph());
          else if (closingGraph && !this.terminalHostFailure) capture(closingGraph);
        } finally {
          try {
            finishEdit(true);
            this.endBoundary(boundary, true);
          } finally {
            if (endPreview) this.previewDepth--;
            endPreview?.();
            frame?.finishRowPreview();
            this.graphOwner = parentGraph;
            rules.close();
          }
        }
      });
    }
  }

  private async record(
    functionId: string,
    parameters: ScriptParameters,
    depth: number,
    transfer: MapTransfer | undefined,
    capture: (graph: MapTransfer) => void,
  ) {
    const frame = new RecordInvocation(this.db, functionId, parameters, transfer);
    frame.rules.onGeneratedReadFailure = (message) => this.appendLog(message);
    let boundary = this.boundary();
    const parentFrame = this.recordFrame;
    const parentGraphOwner = this.graphOwner;
    this.graphOwner = frame.rules;
    this.recordFrame = frame;
    let closingRecordGraphCaptured = false;
    try {
      await frame.rules.enableAsync(
        (input) => {
          if (input.action === 'cancel') {
            const diagnostic = String(input.args[0] ?? '');
            if (diagnostic) this.appendLog(diagnostic);
            frame.requestClose();
            return Promise.resolve(null);
          }
          return this.control(input, depth, functionId);
        },
        () => this.markWrite(),
      );
      // The legacy interactive record owner already owns the same Session
      // control/checkpoint lane as its XF000 caller. Synchronous and preview
      // record paths do not acquire that authority through this registration.
      frame.rules.enableSessionTableCopy(async (args) => {
        const copied = await this.control({ action: 'copyTableRecords', args }, depth, functionId);
        if (typeof copied !== 'number') throw new Error('Invalid Session copy result.');
        return copied;
      });
      await frame.open();
      if (frame.isClosing) {
        this.endBoundary(boundary, !depth);
        return { parameters: frame.rules.parameterMap(), returnMap: frame.closed() };
      }
      let message: string | undefined;
      let checked = false;
      let callErrorReturn = false;
      for (;;) {
        const reply = await this.dialog(frame.dialog(message, checked ? 'success' : 'error'));
        this.guard();
        if (reply.cancel) {
          this.endBoundary(boundary, !depth && !frame.rules.generatedReadFailures);
          return {
            parameters: frame.rules.parameterMap(),
            returnMap: frame.cancelled(),
            normalErrorReturn: callErrorReturn,
          };
        }
        const action = reply.action ?? 'save';
        if (
          action === 'returnRows' ||
          action === 'returnNull' ||
          action === 'selectionPrompt' ||
          action === 'inputPrompt' ||
          action === 'selectionButton' ||
          action === 'selectionLink' ||
          action === 'selectionQuery' ||
          action === 'headerTab' ||
          action === 'headerButton' ||
          action === 'headerQuery' ||
          action === 'headerPrompt' ||
          action === 'headerRow' ||
          action === 'headerRows' ||
          action === 'headerCheck' ||
          action === 'headerLink' ||
          isHeaderTreeAction(action) ||
          action === 'batchQuery' ||
          action === 'batchSelect' ||
          action === 'batchButton' ||
          action === 'batchEdit' ||
          action === 'batchCheck' ||
          action === 'batchPrompt' ||
          action === 'batchSort' ||
          action === 'batchCellPrompt' ||
          action === 'batchList' ||
          action === 'batchFieldPrompt' ||
          action === 'batchFieldList' ||
          action === 'aggregateRow' ||
          action === 'aggregateRowPrepare' ||
          action === 'aggregateRowDiscard' ||
          action === 'aggregateReload' ||
          action === 'aggregateRemove' ||
          action === 'aggregateOutput' ||
          action === 'aggregateAddition'
        )
          throw new Error('単票では行返信を実行できません。');
        if (action === 'recordTab') {
          frame.selectTab(reply.source ?? '');
          continue;
        }
        const attempt = this.boundary();
        const endPreview = action === 'check' ? beginTransactionPreview(this.db) : undefined;
        if (action === 'check') this.previewDepth++;
        let released = false;
        try {
          if (action === 'call' || action === 'recordButton') {
            const target = frame.callTarget(reply.source ?? '');
            const failedBefore = this.failedChild;
            let child;
            try {
              child = await this.invoke(target.functionId, target.parameters, depth + 1);
              this.guard();
              if (this.failedChild !== failedBefore)
                throw new Error(
                  String(child.returnMap.RETURN_MESSAGE ?? '子の処理が失敗しました。'),
                );
            } catch (error) {
              this.endBoundary(attempt, true);
              if (this.stopped) throw error;
              this.failedChild = failedBefore;
              message =
                '子の処理を終了しました: ' +
                (error instanceof Error ? error.message : String(error));
              this.appendLog(message);
              checked = false;
              continue;
            }
            callErrorReturn = child.returnMap.RETURN_CODE === '99';
            const completedCall = await frame.afterCall(child.returnMap);
            this.endBoundary(attempt);
            if (completedCall.close) {
              this.endBoundary(boundary, completedCall.returnMap.RETURN_CODE === '99');
              released = true;
              return {
                parameters: frame.rules.parameterMap(),
                returnMap: completedCall.returnMap,
                normalErrorReturn: callErrorReturn,
              };
            }
            message = listChildMessage(child.returnMap);
            checked = false;
            continue;
          }
          if (action === 'recordZip') {
            frame.lookupZip(reply.source ?? '');
            this.endBoundary(attempt);
            message = '';
            checked = false;
            continue;
          }
          if (action === 'recordList') {
            frame.chooseList(reply.source ?? '', reply.choice);
            this.endBoundary(attempt);
            continue;
          }
          if (action === 'prompt' || action === 'reference') {
            const source = reply.source ?? '';
            const target = frame.selection(action, source);
            if (action === 'prompt') {
              // XF200's field button supplies RETURN_TO=self. RETURN_ROWS therefore closes
              // immediately with code 10, but only code 00 exchanges fields (XF200 source).
              const failedBefore = this.failedChild;
              let result;
              try {
                result = await this.invoke(target.functionId, target.parameters, depth + 1);
                this.guard();
                if (this.failedChild !== failedBefore)
                  throw new Error(
                    String(result.returnMap.RETURN_MESSAGE ?? '候補の呼出に失敗しました。'),
                  );
              } catch (error) {
                this.failedChild = failedBefore;
                throw error;
              }
              const route = result.returnMap.RETURN_TO;
              if (route != null && String(route) !== '') {
                // XF200.returnTo only copies MENU into the caller's map. Other destinations
                // close the record without forwarding the child's destination; self clears it.
                if (frame.promptReturnTo(String(route))) {
                  this.endBoundary(attempt);
                  this.endBoundary(boundary);
                  released = true;
                  return { parameters: frame.rules.parameterMap(), returnMap: frame.closed() };
                }
                delete result.returnMap.RETURN_TO;
              }
              frame.applySelection(action, source, result.returnMap);
              this.endBoundary(attempt);
              message = '';
              checked = false;
              continue;
            }
            const selection = await this.dialog({
              kind: 'selection',
              ...target,
              message: '',
              options: [],
              fields: [],
            });
            this.guard();
            if (selection.cancel) {
              this.endBoundary(attempt, true);
            } else {
              frame.applySelection(action, source, {
                ...target.parameters,
                RETURN_CODE: '00',
                ...selection.values,
              });
              this.endBoundary(attempt);
            }
            message = '';
            checked = false;
            continue;
          }
          if (action === 'edit' || action === 'copy') {
            await frame.transition(action);
            if (frame.isClosing) {
              this.endBoundary(attempt, true);
              this.endBoundary(boundary, true);
              released = true;
              return { parameters: frame.rules.parameterMap(), returnMap: frame.closed() };
            }
            this.endBoundary(attempt);
            message = '';
            checked = false;
            continue;
          }
          let confirmedDelete = false;
          const result = await frame
            .write(action, async () => {
              const confirmation = await this.dialog({
                kind: 'option',
                title: '削除の確認',
                message: 'このレコードを削除しますか？',
                options: ['削除する', '削除しない'],
                fields: [],
              });
              this.guard();
              confirmedDelete = !confirmation.cancel && confirmation.choice === 0;
              return confirmedDelete;
            })
            .catch((error: unknown) => {
              if (
                !confirmedDelete ||
                !isRuleBodyError(error) ||
                this.stopped ||
                this.failedChild ||
                this.terminalHostFailure ||
                isTerminalHostError(error) ||
                this.previewDepth ||
                TableEvaluators.inOperation(this.db) ||
                isTransactionCheckpointProhibited(this.db)
              )
                throw error;
              return error;
            });
          if (result instanceof Error) {
            // AD ran after confirmation and the write. Keep its live Map, but
            // never repair malformed return data or mask a terminal refusal.
            let maps: ReturnType<RuleExecution['snapshotMaps']>;
            try {
              validateReturnMap(frame.rules.snapshotMaps(true).returnMap, functionId);
              maps = frame.rules.snapshotMaps(true, { RETURN_CODE: '99' });
            } catch (error) {
              this.terminalHostFailure ??= terminalHostError(error);
              throw this.terminalHostFailure;
            }
            capture(maps.graph);
            closingRecordGraphCaptured = true;
            this.endBoundary(attempt, true);
            this.endBoundary(boundary, true);
            released = true;
            this.rollback();
            this.recordExceptionDiagnostic(result.message);
            return {
              parameters: maps.parameters,
              returnMap: maps.returnMap,
              normalErrorReturn: true,
            };
          }
          if (frame.isClosing) {
            this.endBoundary(attempt, true);
            this.endBoundary(boundary, true);
            released = true;
            return { parameters: frame.rules.parameterMap(), returnMap: frame.closed() };
          }
          if (action === 'delete' && result === null) {
            this.endBoundary(attempt, true);
            message = '削除を取り消しました。';
            checked = false;
          } else if (action === 'check') {
            this.endBoundary(attempt, true);
            message = '入力内容を確認しました。まだ保存していません。';
            checked = true;
          } else {
            const after = action === 'save' ? frame.afterInsert() : undefined;
            const offerContinue = after?.continueAdd && !after.functionId;
            const saveSnapshot = (ending?: ScriptParameters) => {
              try {
                const maps = frame.rules.snapshotMaps(true, ending);
                capture(maps.graph);
                closingRecordGraphCaptured = true;
                return maps;
              } catch (error) {
                this.terminalHostFailure ??= terminalHostError(error);
                throw this.terminalHostFailure;
              }
            };
            let successorParameters: ScriptParameters | undefined;
            try {
              // Refuse an unrepresentable AC component before committing the INSERT.
              if (after?.functionId) successorParameters = frame.afterInsertParameters();
            } catch (error) {
              this.terminalHostFailure ??= terminalHostError(error);
              throw this.terminalHostFailure;
            }
            let snapshot = saveSnapshot(offerContinue ? undefined : (result ?? undefined));
            this.endBoundary(attempt);
            this.endBoundary(boundary);
            released = true;
            // With ContinueAdd, the INSERT commits before the choice, but does not
            // set the live return code until the user finishes (XF200.java:1610–1635).
            if (offerContinue) {
              if (!TableEvaluators.inOperation(this.db)) this.commit();
            } else this.commitReturn(snapshot.returnMap, functionId);
            if (after?.functionId && successorParameters) {
              await this.afterInsert(after.functionId, successorParameters, depth + 1);
            } else if (offerContinue) {
              const choice = await this.dialog({
                kind: 'option',
                title: '続けて登録',
                message: '登録しました。続けて入力しますか？',
                options: ['終了する', '続けて登録'],
                fields: [],
              });
              this.guard();
              if (!choice.cancel && choice.choice === 1) {
                boundary = this.boundary();
                closingRecordGraphCaptured = false;
                message = frame.continueAdding();
                checked = true;
                continue;
              }
              snapshot = saveSnapshot(result ?? undefined);
            }
            return { parameters: snapshot.parameters, returnMap: snapshot.returnMap };
          }
        } catch (error) {
          if (released) throw error;
          this.endBoundary(attempt, true);
          if (this.stopped || isTerminalHostError(error)) throw error;
          if (
            action !== 'prompt' &&
            (!(error instanceof StorageError) ||
              error.status !== 422 ||
              error.message.startsWith('ルールの実行を取り消しました:'))
          )
            throw error;
          if (frame.isClosing) {
            this.endBoundary(boundary, true);
            released = true;
            return { parameters: frame.rules.parameterMap(), returnMap: frame.closed() };
          }
          if (action === 'save' && error instanceof StorageError) frame.revealError(error.field);
          message = error instanceof Error ? error.message : String(error);
          checked = false;
        } finally {
          if (action === 'check') this.previewDepth--;
          endPreview?.();
        }
      }
    } finally {
      try {
        this.endBoundary(boundary, true);
      } finally {
        this.recordFrame = parentFrame;
        this.graphOwner = parentGraphOwner;
        try {
          if (!closingRecordGraphCaptured && !this.terminalHostFailure)
            capture(frame.rules.mapGraph());
        } finally {
          frame.close();
        }
      }
    }
  }

  private async afterInsert(functionId: string, parameters: ScriptParameters, depth: number) {
    const failedBefore = this.failedChild;
    // Inside an Evaluator the insertion has not committed yet. Isolate only the
    // post-insert child: neither prior parent dirtiness nor child writes imply
    // failure, and recovery must not destroy the enclosing atomic savepoint.
    const atomic = TableEvaluators.inOperation(this.db);
    const boundary = atomic || depth === 1 ? this.boundary() : undefined;
    try {
      const result = await this.invoke(functionId, parameters, depth);
      this.guard();
      // A returned code is not a thrown dispatch failure. A normal successor may
      // leave pending writes for the caller; never merge the successor's return Map.
      if (this.failedChild !== failedBefore || result.childError || result.caughtScriptError)
        throw new Error(
          String(
            result.childError ??
              result.caughtScriptError ??
              result.returnMap.RETURN_MESSAGE ??
              '後続機能が正常に終了しませんでした。',
          ),
        );
      // A standalone registration has no original caller to own this tail.
      // Keep child checkpoints, but discard unsaved work without a notification.
      if (boundary) this.endBoundary(boundary, !atomic);
    } catch (error) {
      if (this.stopped || this.terminalHostFailure || isTerminalHostError(error)) throw error;
      // Outside an Evaluator the parent insertion is already committed and
      // explicit child commits remain durable. Inside one, discard only the
      // post-insert child's pending work. XF200 ignores the child's return map.
      if (boundary) this.endBoundary(boundary, true);
      else this.rollback();
      this.failedChild = failedBefore;
      const message =
        '登録は完了しました。登録後の処理で問題が発生しました: ' +
        (error instanceof Error ? error.message : String(error));
      this.appendLog(message);
      await this.dialog({
        kind: 'option',
        title: '登録後の処理',
        message,
        options: ['閉じる'],
        fields: [],
      });
      this.guard();
    } finally {
      if (boundary) this.endBoundary(boundary, true);
    }
  }

  private async header(
    functionId: string,
    parameters: ScriptParameters,
    depth: number,
    transfer: MapTransfer | undefined,
    capture: (graph: MapTransfer) => void,
  ) {
    const wait = async (offer: ScriptDialog, keys?: ModelField[]) => {
      const reply = await this.dialog(offer, false, keys);
      this.guard();
      return reply;
    };
    const frame = new HeaderInvocation(
      this.db,
      functionId,
      parameters,
      transfer,
      (offer) => wait(offer),
      (offer, fields) => wait(offer, fields),
    );
    frame.rules.onGeneratedReadFailure = (message) => this.appendLog(message);
    const parentFrame = this.headerFrame;
    const parentGraphOwner = this.graphOwner;
    this.graphOwner = frame.rules;
    this.headerFrame = frame;
    const boundary = this.boundary();
    let closingHeaderGraphCaptured = false;
    const finish = (result: ReturnType<HeaderInvocation['result']>) => {
      this.captureBeforeCheckpoint(frame.rules, capture);
      closingHeaderGraphCaptured = true;
      this.endBoundary(boundary);
      this.commitReturn(result.returnMap, functionId);
      return result;
    };
    try {
      await frame.rules.enableAsync(
        (input) => {
          if (input.action === 'cancel') {
            frame.requestClose();
            if (input.args[0]) this.appendLog(String(input.args[0]));
            return Promise.resolve(null);
          }
          return this.control(input, depth, functionId);
        },
        () => this.markWrite(),
      );
      let message = await frame.open();
      if (frame.closedAtEntry) return finish(frame.result());
      for (;;) {
        if (frame.closedAtEntry) return finish(frame.result());
        const reply = await this.dialog(frame.dialog(message));
        this.guard();
        if (reply.cancel) return finish(frame.result());
        if (isHeaderTreeAction(reply.action)) {
          message = await frame.treeAction(reply.action, reply.source!);
          continue;
        }
        if (reply.action === 'headerTab') {
          await frame.selectTab(reply.source!);
          message = '';
          continue;
        }
        if (reply.action === 'headerQuery') {
          await frame.query(reply.query!);
          message = '';
          continue;
        }
        if (reply.action === 'headerPrompt') {
          const target = frame.filterPrompt(reply.source!, reply.values);
          const attempt = this.boundary();
          const failedBefore = this.failedChild;
          frame.retainFilterInput(target);
          try {
            const result = await this.invoke(target.functionId, target.parameters, depth + 1);
            this.guard();
            if (this.failedChild !== failedBefore)
              throw new Error(
                String(result.returnMap.RETURN_MESSAGE ?? '候補の呼出に失敗しました。'),
              );
            const close = frame.applyFilterPrompt(target, result.returnMap);
            this.endBoundary(attempt);
            if (close) return finish(frame.result());
            message = String(result.returnMap.RETURN_MESSAGE ?? '');
          } catch (error) {
            this.endBoundary(attempt, true);
            if (this.stopped || this.terminalHostFailure || isTerminalHostError(error)) throw error;
            this.failedChild = failedBefore;
            message =
              '候補の呼出を終了しました: ' +
              (error instanceof Error ? error.message : String(error));
            this.appendLog(message);
          }
          continue;
        }
        if (reply.action === 'headerLink' && reply.selection) {
          const target = frame.linkedAction(reply.source!, reply.selection);
          const attempt = this.boundary();
          const failedBefore = this.failedChild;
          try {
            const result = await this.invoke(target.functionId, target.parameters, depth + 1);
            this.guard();
            if (this.failedChild !== failedBefore || String(result.returnMap.RETURN_CODE) === '99')
              throw new Error(
                String(result.returnMap.RETURN_MESSAGE ?? 'リンク先の処理が失敗しました。'),
              );
            this.endBoundary(attempt);
            if (frame.afterLinkedChild(result.returnMap)) return finish(frame.result());
            // Unlike processRow, linked calls do not replace messages or refresh the parent.
          } catch (error) {
            this.endBoundary(attempt, true);
            if (this.stopped || this.terminalHostFailure || isTerminalHostError(error)) throw error;
            this.failedChild = failedBefore;
            message =
              'リンク先の処理を終了しました: ' +
              (error instanceof Error ? error.message : String(error));
            this.appendLog(message);
          }
          continue;
        }
        if (reply.action === 'headerCheck' && reply.selection) {
          frame.toggleCheck(reply.selection);
          message = '';
          continue;
        }
        if (reply.action === 'headerRow' && reply.selection) {
          const action = frame.rowAction(reply.selection);
          if (!action.call) return finish(frame.result());
          const attempt = this.boundary();
          const failedBefore = this.failedChild;
          let result;
          try {
            result = await this.invoke(action.call.functionId, action.call.parameters, depth + 1);
            this.guard();
            if (this.failedChild !== failedBefore || String(result.returnMap.RETURN_CODE) === '99')
              throw new Error(
                String(result.returnMap.RETURN_MESSAGE ?? '子の処理が正常に終了しませんでした。'),
              );
            this.endBoundary(attempt);
          } catch (error) {
            this.endBoundary(attempt, true);
            if (this.stopped) throw error;
            this.failedChild = failedBefore;
            message =
              '子の処理を終了しました: ' + (error instanceof Error ? error.message : String(error));
            this.appendLog(message);
            continue;
          }
          if (await frame.afterRowChild(result.returnMap, result.graph))
            return finish(frame.result());
          message = listChildMessage(result.returnMap);
          continue;
        }
        if (reply.action === 'headerRows' && reply.selections) {
          if (frame.rowsReturn(reply.selections)) return finish(frame.result());
          message = '選択行を返信しました。';
          continue;
        }
        const button = frame.button(reply.source!);
        if (button.action === 'EXIT') return finish(frame.result(true));
        const target = frame.target(reply.source!);
        const attempt = this.boundary();
        const failedBefore = this.failedChild;
        let result;
        try {
          const sharedArguments = button.action === 'ADD' ? frame.rules.mapGraph() : undefined;
          result = await this.invoke(
            target.functionId,
            target.parameters,
            depth + 1,
            sharedArguments,
          );
          this.guard();
          if (button.action === 'ADD') {
            // XF300:1983–1985 passes the parent Map; it does not adopt a child's
            // rebound Map. Shared nodes/epochs still return in either case.
            if (
              !result.graph?.parametersMapId ||
              result.graph.parametersMapId === sharedArguments?.parametersMapId
            )
              frame.rules.reconcileChildParameters(
                result.parameters,
                result.graph,
                sharedArguments,
              );
            else frame.rules.applyGraph(result.graph);
          }
          if (this.failedChild !== failedBefore || String(result.returnMap.RETURN_CODE) === '99')
            throw new Error(
              String(result.returnMap.RETURN_MESSAGE ?? '子の処理が正常に終了しませんでした。'),
            );
          this.endBoundary(attempt);
        } catch (error) {
          this.endBoundary(attempt, true);
          if (this.stopped) throw error;
          this.failedChild = failedBefore;
          message =
            '子の処理を終了しました: ' + (error instanceof Error ? error.message : String(error));
          this.appendLog(message);
          continue;
        }
        if (await frame.afterChild(button.action, result.returnMap)) return finish(frame.result());
        message = listChildMessage(result.returnMap);
      }
    } finally {
      try {
        this.endBoundary(boundary, true);
      } finally {
        this.headerFrame = parentFrame;
        this.graphOwner = parentGraphOwner;
        try {
          if (!closingHeaderGraphCaptured && !this.terminalHostFailure)
            capture(frame.rules.mapGraph());
        } finally {
          frame.close();
        }
      }
    }
  }
  private async run() {
    try {
      this.db.exec('BEGIN IMMEDIATE');
      const result = await this.invoke(this.state.functionId, this.parameters, 0);
      this.guard();
      if (this.failedChild || (result.returnMap.RETURN_CODE === '99' && !result.normalErrorReturn))
        throw new Error(
          result.returnMap.RETURN_MESSAGE == null
            ? '呼び出した処理が失敗しました。'
            : listChildMessage(result.returnMap),
        );
      if (this.externalScript) assertExternalScriptClose(result.returnMap);
      if (this.serviceTurn) {
        const RESULT = serviceResult(result.returnMap);
        this.authorize?.('commit');
        endTransaction(this.db, true);
        this.publishSession(this.session, 'commit');
        this.state = { ...this.state, status: 'completed', commits: 1, result: { RESULT } };
        return;
      }
      // Session attributes are in-memory state, not JDBC writes. Ordinary
      // close and failure both preserve them; the SQL checkpoint still governs
      // rows, audit, versions and output publication.
      if (
        this.dirty &&
        result.returnMap.RETURN_CODE !== '99' &&
        (this.externalScript ||
          this.document.functions.find((fn) => fn.id === this.state.functionId)?.type !== 'XF000')
      )
        throw new Error(
          '未確定の変更を取り消しました。処理定義でinstance.commit()を実行してください。',
        );
      endTransaction(this.db, false);
      if (result.returnMap.RETURN_CODE === '99' || this.dirty) this.resetSession();
      this.publishSession(structuredClone(this.session), 'close');
      if (this.state.console) this.recordConsole();
      // Keep direct-launch error presentation separate from invocation semantics.
      // There is no suspended caller here: retain the existing failed UI badge,
      // but expose the native Map99 instead of throwing it away as an exception.
      const reportDiagnostic = ['XF290', 'XF390'].includes(
        this.document.functions.find((fn) => fn.id === this.state.functionId)?.type ?? '',
      )
        ? result.childError
        : undefined;
      this.state = {
        ...this.state,
        status: reportDiagnostic ? 'failed' : 'completed',
        ...(reportDiagnostic ? { error: reportDiagnostic } : {}),
        ...publicExecutionResult(result.returnMap),
        outputs: reportDiagnostic
          ? undefined
          : // XF290.execute renders an ordinary99 before returning normally. Other
            // callers'99 completion still suppresses their enclosing output set.
            result.returnMap.RETURN_CODE === '99' &&
              !['XF290', 'XF390'].includes(
                this.document.functions.find((fn) => fn.id === this.state.functionId)?.type ?? '',
              )
            ? []
            : [...this.outputs.values()].map(({ bytes, ...meta }) => ({
                ...meta,
                size: bytes.length,
              })),
        pending: undefined,
      };
    } catch (error) {
      let failure = error;
      try {
        endTransaction(this.db, false);
      } catch (recoveryError) {
        failure = recoveryError;
        this.cleanupFailure = new AggregateError([recoveryError], 'Execution rollback failed.');
      }
      if (this.state.console) {
        const schedule = this.state.console.schedule;
        if (schedule?.armed)
          this.updateTimer({
            armed: false,
            generation: ++this.timerGeneration,
            target: undefined,
          });
        this.consoleLine(failure instanceof Error ? failure.message : '処理に失敗しました。');
        this.recordConsole();
      }
      this.outputs.clear();
      this.resetSession();
      this.publishSession(structuredClone(this.session), 'rollback');
      this.state = {
        ...this.state,
        status: this.stopped ? 'cancelled' : 'failed',
        pending: undefined,
        error: failure instanceof Error ? failure.message : '処理に失敗しました。',
      };
    } finally {
      // A direct aggregate frame can reuse the connection after its child exits.
      this.releaseStatementLog?.();
      this.releaseHostAccess();
      clearTimeout(this.timer);
      if (this.outputs.size) setTimeout(() => this.outputs.clear(), 600000).unref();
      const cleanupErrors: unknown[] = [];
      try {
        this.closeSelectionRules();
      } catch (error) {
        cleanupErrors.push(error);
      }
      try {
        if (!this.keepDatabaseOpen) closeDatabase(this.db);
      } catch (error) {
        cleanupErrors.push(error);
      }
      if (cleanupErrors.length) {
        this.cleanupFailure = new AggregateError(cleanupErrors, 'Execution disposal failed.');
        this.outputs.clear();
        this.state = {
          ...this.state,
          status: this.stopped ? 'cancelled' : 'failed',
          pending: undefined,
          outputs: undefined,
          error: [this.state.error, ...cleanupErrors.map(String)].filter(Boolean).join('; '),
        };
      }
      // Cleanup failure must not strand a start/reply/cancel waiter or retain the
      // project admission lock. A terminal state always reaches its owner.
      try {
        this.finish();
      } finally {
        this.emit();
      }
    }
  }

  private async control(
    input: { action: string; args: unknown[] },
    depth: number,
    callerId: string,
  ) {
    this.guard();
    let result: unknown = null;
    switch (input.action) {
      case 'checklist': {
        const method = String(input.args[0]);
        const args = input.args.slice(1);
        if (method === 'request') {
          const dialog = this.checkList.request(args[0]);
          try {
            const reply = await this.dialog(dialog, true);
            result = this.checkList.accept(dialog, reply.checked ?? [], reply.cancel);
          } finally {
            this.checkList.clear();
          }
        } else result = this.checkList.operation(method, args);
        break;
      }
      case 'workspaceFile': {
        const dialog = workspaceChooser(this.db, input.args);
        const reply = await this.dialog(dialog, true);
        result = reply.cancel ? '' : reply.values.path;
        break;
      }
      case 'dialog': {
        const parsed = scriptDialogSchema.safeParse(input.args[0]);
        if (!parsed.success)
          throw terminalHostError(new Error('未対応または不正なダイアログ定義です。'));
        if (parsed.data.kind === 'input') {
          const dialog: ScriptDialog = parsed.data;
          const choosers = () =>
            Object.fromEntries(
              dialog.fields
                .filter((field) => field.chooser)
                .map((field) => [
                  field.key,
                  {
                    currentFolder: field.chooser!.currentFolder,
                    filter: field.chooser!.filter,
                  },
                ]),
            );
          const itemIndexes = () =>
            Object.fromEntries(
              dialog.fields
                .filter((field) => field.type === 'LISTBOX')
                .map((field) => [
                  field.key,
                  field.itemIndex ??
                    field.items.findIndex((item) => isDeepStrictEqual(item.value, field.value)),
                ]),
            );
          for (const field of dialog.fields)
            if (field.prompt) {
              try {
                recordPromptFunction(this.document, inputPromptCall(field, dialog.fields));
              } catch (error) {
                field.promptDiagnostic = error instanceof Error ? error.message : String(error);
              }
            }
          for (;;) {
            const reply = await this.dialog(dialog, true);
            for (const field of dialog.fields)
              if (Object.hasOwn(reply.values, field.key)) field.value = reply.values[field.key];
            if (reply.cancel || reply.action !== 'inputPrompt') {
              result = {
                ...reply,
                choosers: choosers(),
                inputItems: itemIndexes(),
                values: Object.fromEntries(dialog.fields.map((field) => [field.key, field.value])),
              };
              break;
            }
            const field = dialog.fields.find((field) => field.key === reply.source)!;
            const call = inputPromptCall(field, dialog.fields);
            const attempt = this.boundary();
            const failedBefore = this.failedChild;
            let closeInput = false;
            try {
              const child = await this.invoke(
                call.functionId,
                inputPromptParameters(call, dialog.fields),
                depth + 1,
              );
              this.guard();
              if (this.failedChild !== failedBefore)
                throw new Error(
                  String(child.returnMap.RETURN_MESSAGE ?? '候補の呼出に失敗しました。'),
                );
              closeInput = child.returnMap.RETURN_TO === 'MENU';
              dialog.fields = applyInputPrompt(call, dialog.fields, child.returnMap);
              this.endBoundary(attempt);
              // XFInputDialog.returnTo recognizes only MENU; request returns -1, with live field values.
              if (closeInput) {
                result = {
                  cancel: true,
                  choosers: choosers(),
                  inputItems: itemIndexes(),
                  values: Object.fromEntries(
                    dialog.fields.map((field) => [field.key, field.value]),
                  ),
                };
                break;
              }
            } catch (error) {
              this.endBoundary(attempt, true);
              if (this.stopped) throw error;
              this.failedChild = failedBefore;
              if (closeInput) {
                result = {
                  cancel: true,
                  choosers: choosers(),
                  inputItems: itemIndexes(),
                  values: Object.fromEntries(
                    dialog.fields.map((field) => [field.key, field.value]),
                  ),
                };
                break;
              }
              dialog.message =
                '候補の呼出を終了しました: ' +
                (error instanceof Error ? error.message : String(error));
              this.appendLog(dialog.message);
            }
          }
        } else result = await this.dialog(parsed.data, true);
        break;
      }
      case 'call':
      case 'sessionCall': {
        if (
          !this.serviceTurn &&
          input.action === 'sessionCall' &&
          !this.document.functions.some(({ id }) => id === input.args[0])
        ) {
          readCallWireParameters(input.args[1]);
          return { dispatchFailure: '呼び出す機能がありません。' };
        }
        if (
          input.action === 'call' &&
          this.state.console &&
          this.document.functions.find((fn) => fn.id === callerId)?.type === 'XF000'
        ) {
          const child = this.document.functions.find((fn) => fn.id === String(input.args[0]));
          this.consoleLine(
            `${child?.name ?? String(input.args[0])}(${String(input.args[0])}) を開始しました。`,
          );
        }
        try {
          const child = await this.invoke(
            String(input.args[0]),
            readCallWireParameters(input.args[1]),
            depth + 1,
            input.args[2] as MapTransfer | undefined,
          );
          // Native caught rule errors already carry a diagnostic separately
          // from their Map99. Other child/setup failures keep their guards.
          const callerType = this.document.functions.find((fn) => fn.id === callerId)?.type;
          const childType = this.document.functions.find(
            (fn) => fn.id === String(input.args[0]),
          )?.type;
          if (
            child.childError &&
            callerType === 'XF000' &&
            childType !== 'XF290' &&
            childType !== 'XF390'
          )
            throw new Error(child.childError);
          result = child;
        } catch (error) {
          this.rememberHostFailure(error);
          // No child work ran at a clean preview boundary; it is an actionable
          // CHECK refusal, not a failed child that poisons a later correction.
          if (!(error instanceof TimerPreviewBoundaryError)) this.failedChild = true;
          throw error;
        }
        const returned = (result as { returnMap: ScriptParameters }).returnMap;
        if (
          input.action === 'call' &&
          this.document.functions.find((fn) => fn.id === callerId)?.type === 'XF000' &&
          returned.RETURN_TO != null &&
          String(returned.RETURN_TO) === callerId
        )
          delete returned.RETURN_TO;
        // Only XF000.callFunction marks errorHasOccured for a normal child 99.
        // Screen callers keep the returned Map/code and may still close or continue.
        if (
          input.action === 'call' &&
          this.document.functions.find((fn) => fn.id === callerId)?.type === 'XF000' &&
          returned.RETURN_CODE === '99'
        )
          this.normalCallErrors.add(depth);
        if (
          input.action === 'call' &&
          this.consoleDepth === depth &&
          returned.RETURN_TO != null &&
          String(returned.RETURN_TO) !== ''
        )
          this.consoleRouted = true;
        break;
      }
      case 'copyTableRecords':
        this.assertTransactionOwner();
        assertTransactionCheckpointAllowed(this.db);
        if (this.previewDepth || this.failedChild || TableEvaluators.inOperation(this.db))
          throw terminalHostError(new Error('この実行位置では表を複写できません。'));
        this.authorize?.('commit');
        result = await copySessionTable(
          {
            view: (work) => {
              this.guard();
              return work(this.db);
            },
            commit: () => this.commit(),
            rollback: () => this.rollback(),
            wrote: (count) => {
              if (count > 0) this.markWrite();
            },
          },
          this.document,
          callerId,
          input.args,
        );
        break;
      case 'commit':
        this.commit();
        break;
      case 'rollback':
        this.rollback();
        break;
      case 'cancel':
        this.failedChild = true;
        throw new Error(String(input.args[0]));
      case 'status':
      case 'log':
        if (input.action === 'status' && this.state.console) {
          this.consoleLine(String(input.args[0]), !!input.args[1]);
        } else {
          if (input.action === 'status' && input.args[1]) this.replaceLastStatusLog();
          this.scriptProcessLog(String(input.args[0]));
        }
        break;
      default:
        throw terminalHostError(new Error('未対応のInstance APIです: ' + input.action));
    }
    this.guard();
    return result;
  }

  private async invoke(
    functionId: string,
    parameters: ScriptParameters,
    depth: number,
    transfer?: MapTransfer,
  ) {
    this.authorize?.('dispatch');
    if (this.serviceTurn) {
      const fn = this.document.functions.find((item) => item.id === functionId);
      if (!fn || !this.serviceTurn.functions.has(functionId) || !serviceFunction(fn))
        refuseServiceOperation('未公開・対話型の機能呼出');
    }
    const frame = { functionId, frameId: randomUUID(), depth };
    this.activeFunctionFrames.push(frame);
    try {
      // The frame is already registered in the execution before host observers
      // run; only that authoritative stack can anchor a child delegation.
      this.frames?.enter({ ...frame });
      const invoke = () => this.invokeTracked(functionId, parameters, depth, transfer);
      return await (this.activity?.invoke(frame, invoke) ?? invoke());
    } finally {
      try {
        this.frames?.leave({ ...frame });
      } finally {
        const index = this.activeFunctionFrames.indexOf(frame);
        if (index !== -1) this.activeFunctionFrames.splice(index, 1);
      }
    }
  }

  private async invokeTracked(
    functionId: string,
    parameters: ScriptParameters,
    depth: number,
    transfer?: MapTransfer,
  ) {
    try {
      // Script calls carry their own graph and restore it inside the suspended VM.
      // UI calls have no VM on the stack: use the nearest owning frame, preserving shallow
      // copy semantics (object values shared even when HEADER/CALL copy the Map itself).
      const owner = transfer ? undefined : this.graphOwner;
      // UI-generated parameters are a fresh Map, while retaining shared values.
      // Script calls (and XF300 ADD) explicitly carry the shared argument Map root.
      if (owner) transfer = { ...owner.mapGraph(), parametersMapId: undefined };
      let graph: MapTransfer | undefined = transfer
        ? { ...transfer, returned: { ...transfer.parameters }, returnedMapId: undefined }
        : undefined;
      let captured = false;
      let result;
      let closeObserved = false;
      const observeClose = (returnCode: unknown) => {
        closeObserved = true;
        this.nativeFunctionCloseObserver?.({ functionId, returnCode });
      };
      try {
        result = await this.invokeFunction(
          functionId,
          parameters,
          depth,
          transfer,
          (value) => {
            graph = value;
            captured = true;
          },
          observeClose,
        );
      } catch (error) {
        const type = this.document.functions.find((fn) => fn.id === functionId)?.type;
        if (
          !captured ||
          !graph ||
          !['XF100', 'XF110', 'XF200', 'XF300', 'XF310'].includes(type ?? '') ||
          this.stopped ||
          this.failedChild ||
          this.terminalHostFailure ||
          this.previewDepth ||
          TableEvaluators.inOperation(this.db) ||
          isTransactionCheckpointProhibited(this.db) ||
          isTerminalHostError(error) ||
          error instanceof RuleVMError ||
          (error instanceof StorageError &&
            !(error instanceof RuleScriptError) &&
            error.status !== 409)
        )
          throw error;
        this.guard();
        const recovery = new RuleExecution(this.db, this.document, functionId, parameters, graph);
        try {
          recovery.restoreCapturedReturnMap();
          validateReturnMap(recovery.snapshotMaps(true).returnMap, functionId);
          const maps = recovery.snapshotMaps(true, { RETURN_CODE: '99' });
          graph = maps.graph;
          result = {
            parameters: maps.parameters,
            returnMap: maps.returnMap,
            normalErrorReturn: true,
            caughtScriptError: error instanceof Error ? error.message : String(error),
          };
        } catch (recoveryError) {
          throw terminalHostError(recoveryError);
        } finally {
          recovery.close();
        }
        this.rollback();
        this.recordExceptionDiagnostic(error instanceof Error ? error.message : String(error));
      }
      if (this.terminalHostFailure) throw this.terminalHostFailure;
      // A native caught-report diagnostic is not a failed invocation. Apply its
      // graph/current Map exactly as on any other valid return, including UI calls.
      // Invalid Maps and genuine host refusals still throw through the guards below.
      owner?.applyGraph(graph);
      validateReturnMap(result.returnMap, functionId);
      const returned = {
        ...result,
        returnMap: hostReturnMap(result.returnMap, graph?.returned),
        graph,
      };
      if (!closeObserved) observeClose(returned.returnMap.RETURN_CODE);
      return returned;
    } catch (error) {
      // Retain trusted origin BEFORE a native caller can catch/reset/wrap it.
      // This includes callee throws and terminal graph/Map failures, not just
      // successful returns. Ordinary report99 and unmarked errors stay ordinary.
      this.rememberHostFailure(error);
      throw this.terminalHostFailure ?? error;
    }
  }

  private async invokeFunction(
    functionId: string,
    parameters: ScriptParameters,
    depth: number,
    transfer: MapTransfer | undefined,
    capture: (graph: MapTransfer) => void,
    observeClose: (returnCode: unknown) => void,
  ): Promise<{
    parameters: ScriptParameters;
    returnMap: ScriptParameters;
    normalErrorReturn?: boolean;
    childError?: string;
    caughtScriptError?: string;
  }> {
    const selection = depth ? this.selectionState() : undefined;
    if (selection) this.resetSelection();
    // A child console owns only its own visible panel. Preserve its bounded record
    // on return, then restore the ordinary parent's non-console state.
    const nestedConsole =
      depth > 0 &&
      this.document.functions.some(
        (fn) => fn.id === functionId && fn.type === 'XF000' && !!fn.attributes.TimerOption,
      );
    const parentConsole = this.state.console;
    const suspended = nestedConsole && parentConsole ? { console: parentConsole } : undefined;
    const parentDepth = this.consoleDepth;
    const parentRouted = this.consoleRouted;
    const parentMenu = this.consoleReturnToMenu;
    const parentStep = this.activeConsoleStep;
    const parentOperations = this.operations;
    if (nestedConsole) this.normalCallErrors.delete(depth);
    const boundary = this.boundary();
    if (suspended) {
      this.suspendedConsoles.push(suspended);
      this.refreshSuspendedTimers();
    }
    try {
      const { renderedReport, ...result } = await this.invokeFrame(
        functionId,
        parameters,
        depth,
        transfer,
        capture,
      );
      const ownerType = this.document.functions.find((fn) => fn.id === functionId)?.type;
      // Read screen closures with an ordinary 99 merely skip the checkpoint.
      // A caught read exception rolls back at the owning screen, not here.
      const pendingRead =
        depth > 0 && ['XF100', 'XF110', 'XF200', 'XF300', 'XF310'].includes(ownerType ?? '');
      const rollback = result.returnMap.RETURN_CODE === '99' && !pendingRead;
      try {
        validateReturnMap(result.returnMap, functionId);
      } catch (error) {
        this.endBoundary(boundary, rollback);
        throw error;
      }
      observeClose(result.returnMap.RETURN_CODE);
      this.endBoundary(boundary, rollback);
      if (renderedReport) {
        // XF290:138–145,418–425 renders even for an ordinary 99. Outside a
        // preview, retain the bytes separately from the child-99 SQL rollback.
        // Only a removal CHECK can commit while admitting the previewed row.
        // In other previews, the caller still sees changes to shared attributes.
        if (this.removalCheckpointPreview) this.session.attributes = boundary.session.attributes;
        if (!this.previewDepth) {
          this.outputs.set(renderedReport.id, renderedReport);
          // An enclosing atomic Evaluator still owns all nested non-SQL effects.
          if (TableEvaluators.inOperation(this.db))
            TableEvaluators.onRollback(this.db, () => this.outputs.delete(renderedReport.id));
        }
      }
      return result;
    } catch (error) {
      if (nestedConsole && this.consoleDepth === depth && this.state.console)
        this.consoleLine(error instanceof Error ? error.message : '処理に失敗しました。');
      throw error;
    } finally {
      try {
        this.endBoundary(boundary, true);
      } finally {
        if (nestedConsole && this.consoleDepth === depth && this.state.console) {
          this.consoleProcessOmitted = this.recordConsole() ?? 0;
          this.retainedConsoleRecord = true;
          this.unpinTick(this.activeConsoleStep);
          this.trimReplies([...this.replies.keys()].at(-1));
          this.activeConsoleStep = parentStep;
          this.operations = parentOperations;
          const restored = suspended?.console ?? parentConsole;
          const schedule = restored?.schedule;
          this.state = {
            ...this.state,
            console: restored
              ? {
                  ...restored,
                  processOmitted: this.consoleProcessOmitted || undefined,
                  ...(schedule ? { schedule: { ...schedule } } : {}),
                }
              : undefined,
          };
          this.consoleDepth = parentDepth;
          this.consoleRouted = parentRouted;
          this.consoleReturnToMenu = parentMenu;
          this.resetTimerExpiry();
        }
        if (suspended) this.popSuspendedConsole(suspended);
        if (nestedConsole) this.normalCallErrors.delete(depth);
        if (selection) {
          this.closeSelectionRules();
          Object.assign(this, selection);
        }
      }
    }
  }

  private async invokeFrame(
    functionId: string,
    parameters: ScriptParameters,
    depth: number,
    transfer: MapTransfer | undefined,
    capture: (graph: MapTransfer) => void,
  ): Promise<{
    parameters: ScriptParameters;
    returnMap: ScriptParameters;
    normalErrorReturn?: boolean;
    childError?: string;
    caughtScriptError?: string;
    renderedReport?: ReportOutput;
  }> {
    this.guard();
    if (depth >= 16) throw webLimitRefusal('機能呼出の深さが上限を超えました。');
    // Preparation is selected for the authenticated scope by the host. It is
    // not permission to execute: root and child authorization are separate.
    const preparation = this.preparation ?? runtimePreparation(this.document);
    const prepared = preparation.prepare(functionId);
    const fn =
      'status' in prepared
        ? this.document.functions.find((item) => item.id === functionId)
        : prepared.fn;
    if (!fn) throw new Error('機能がありません: ' + functionId);
    if (this.externalScript) assertExternalScriptFunction(fn);
    const startIssues = functionStartIssues(fn, this.document);
    if (startIssues.length)
      throw terminalHostError(
        new Error(startIssues.map(({ target, message }) => `${target}: ${message}`).join('\n')),
      );
    if (['XF290', 'XF390'].includes(fn.type)) {
      // A report under CHECK is an atomic preview, including its outputs and
      // caller tail. The normal CHECK publication must not promote that turn.
      if (this.previewDepth) this.reportPreviewGeneration++;
      const rules = new RuleExecution(this.db, this.document, functionId, parameters, transfer);
      const failedBefore = this.failedChild;
      const parent = this.graphOwner;
      this.graphOwner = rules;
      let closing = false;
      try {
        const headerDetail =
          'status' in prepared
            ? fn.type === 'XF390'
              ? headerDetailReportDefinition(this.document, fn)
              : undefined
            : prepared.headerReport;
        const def =
          ('status' in prepared ? undefined : prepared.report) ??
          headerDetail?.definition ??
          reportDefinition(this.document, fn);
        let cancelled = false;
        await rules.enableAsync(
          (input) => {
            if (input.action === 'cancel') {
              cancelled = true;
              if (input.args[0]) this.appendLog(String(input.args[0]));
              return Promise.resolve(null);
            }
            return this.control(input, depth, functionId);
          },
          () => {
            this.dirty = true;
          },
        );
        const scope: RecordValues = {};
        const record = await readReportRecord(
          this.db,
          rules,
          this.document,
          fn,
          def,
          parameters,
          scope,
        );
        this.guard();
        if (!record) rules.setReportReturnCode('01');
        if (cancelled || !record) {
          closing = true;
          const result = rules.finalizeReportReturn();
          capture(result.graph);
          // XF290:138–145,332–338: isClosing (cancel/missing row), not a
          // return-code test, prevents rendering. closeFunction still uses its
          // final code to decide commit; preserve that existing transaction path.
          this.commitReturn(result.returnMap, functionId);
          return { ...result, normalErrorReturn: result.returnMap.RETURN_CODE === '99' };
        }
        const id = randomUUID();
        const name = 'report-' + id + '.pdf';
        // XF390:592–595 stamps FILE_NAME after the header read, before ANY
        // detail rule. The name is inert until successful bytes are published.
        rules.setReportFileName(name);
        const states = rules.states(scope);
        const colors = Object.fromEntries(
          Object.keys(scope).map((source) => [
            source,
            states[source.replace('.', '_')]?.color ?? 'black',
          ]),
        );
        const reportValues = rules.reportValues(scope);
        const text = reportTextResolver(
          this.db,
          this.document,
          fn,
          reportValues,
          colors,
          this.reportAdapters.format,
        );
        const tables = [];
        const detailHeaderValues = { ...reportValues };
        for (const block of headerDetail?.blocks ?? []) {
          const records = await readHeaderDetailReportBlock(
            this.db,
            rules,
            this.document,
            fn,
            block,
            detailHeaderValues,
          );
          this.guard();
          // XF390:179–185 checks isClosing only before PDF creation. Native
          // cancelWithMessage in detail BR/AR sets01, but :835–1017 still reads
          // all rows/blocks and completes the PDF. guard()/exceptions continue
          // to abort external cancellation and real rule/render failures.
          // Read the actual header objects, not the detail namespace: a local
          // alias can shadow a header cell whose held reference was still edited.
          Object.assign(detailHeaderValues, rules.reportValues(scope));
          tables.push(
            headerDetailReportTable(
              this.db,
              this.document,
              fn,
              def,
              block,
              records,
              this.reportAdapters.format,
            ),
          );
        }
        const warnings: string[] = [];
        const bytes = await this.cancellable(
          renderReportPdf({
            signal: this.outputAbort.signal,
            document: this.document,
            fn,
            definition: def,
            assets: readAssets(this.db).assets,
            values: reportValues,
            text,
            externalValue: text.externalValue,
            graphics: this.reportAdapters.graphics,
            warning: (message) => {
              this.guard();
              warnings.push(message);
              this.appendLog(message);
            },
            tables,
            footer: (() => {
              const text = reportTextResolver(
                this.db,
                this.document,
                fn,
                detailHeaderValues,
                Object.fromEntries(
                  Object.entries(rules.states(scope)).map(([binding, state]) => [
                    Object.keys(scope).find((source) => source.replace('.', '_') === binding) ||
                      binding,
                    state.color || 'black',
                  ]),
                ),
                this.reportAdapters.format,
              );
              return { text, values: detailHeaderValues, externalValue: text.externalValue };
            })(),
          }),
        );
        this.guard();
        if (
          this.outputs.size >= 20 ||
          [...this.outputs.values()].reduce((sum, out) => sum + out.bytes.length, bytes.length) >
            32 * 1024 * 1024
        )
          throw webLimitRefusal('一連のPDF出力の上限(20件/32MB)を超えています。');
        closing = true;
        let result: ReturnType<RuleExecution['finalizeReportReturn']>;
        try {
          result = rules.finalizeReportReturn({ name, id }, fn.type === 'XF390');
          capture(result.graph);
          validateReturnMap(result.returnMap, functionId);
        } catch (error) {
          // Invalid terminal Maps/serialization cannot become a caught report99.
          throw terminalHostError(error);
        }
        const output: ReportOutput = {
          id,
          name,
          mime: 'application/pdf',
          bytes,
          reportFunction: { id: fn.id, name: fn.name },
          ...(warnings.length ? { warnings } : {}),
        };
        // A normal 99 suppresses commit and caller GET, not native PDF generation.
        // Publish after invokeFunction's existing child-local rollback; exceptions
        // never reach this point. Do not expose internal bytes through the guest Map.
        if (result.returnMap.RETURN_CODE === '99')
          return { ...result, renderedReport: output, normalErrorReturn: true };
        this.outputs.set(id, output);
        TableEvaluators.onRollback(this.db, () => this.outputs.delete(id));
        // XF290.closeFunction:321–324 commits successful report reads/rule effects.
        // Rendering and all guest serialization must succeed before this checkpoint.
        // Enlist bytes first so they share that checkpoint (or an Evaluator's owner).
        this.commitReturn(result.returnMap, functionId);
        return result;
      } catch (error) {
        // XF290:315–354: report/rule/output errors roll back all pending shared
        // work, not just this report frame. Rebase suspended callers for retry;
        // real prior checkpoints (including child SAVE) remain durable.
        if (!this.previewDepth && !TableEvaluators.inOperation(this.db)) this.rollback();
        // Invalid terminal Maps/serialization remain visible diagnostics, never
        // repaired. Actual native rule/render errors close with the current Map
        // stamped99; preserve error provenance for existing caller recovery.
        if (
          closing ||
          this.stopped ||
          // A real failed child/host refusal may have been caught by guest code.
          // Its later commit refusal is not an ordinary report error to repair.
          this.failedChild ||
          isTerminalHostError(error) ||
          error instanceof RuleVMError ||
          (error instanceof StorageError && !(error instanceof RuleScriptError))
        )
          throw error;
        const message = error instanceof Error ? error.message : String(error);
        this.appendLog(message);
        try {
          rules.setReportReturnCode('99');
          const result = rules.finalizeReportReturn();
          capture(result.graph);
          // Only a valid ordinary-error Map may recover this frame. A failure
          // while finalizing that Map is terminal, never another script error99.
          this.failedChild = failedBefore;
          // XF290:148–151 / XF390:188–192 shows every caught report error,
          // not only setup errors. Keep that diagnostic separate from native99.
          // Direct roots display it via failed presentation; native callers need
          // it in their next dialog as well as the log, never a fabricated Map key.
          this.recordExceptionDiagnostic(message, true);
          return { ...result, normalErrorReturn: true, childError: message };
        } catch (recoveryError) {
          throw terminalHostError(recoveryError);
        }
      } finally {
        this.graphOwner = parent;
        rules.close();
      }
    }
    if (fn.type === 'XF200') {
      const result = await this.record(functionId, parameters, depth, transfer, capture);
      return { ...result, normalErrorReturn: result.returnMap.RETURN_CODE === '99' };
    }
    if (fn.type === 'XF310') {
      const result = await this.aggregate(functionId, parameters, depth, transfer, capture);
      return { ...result, normalErrorReturn: result.returnMap.RETURN_CODE === '99' };
    }
    if (fn.type === 'XF300') return this.header(functionId, parameters, depth, transfer, capture);
    if (fn.type === 'XF110') return this.batch(functionId, parameters, depth, transfer, capture);
    if (fn.type === 'XF100') {
      promptTarget(this.document, { functionId, put: [], get: [] }, true);
      const rowMode = xf100SelectionMode(fn);
      const multiple = rowMode === 'multiple';
      const filters = Object.fromEntries(
        fn.filters
          .filter((field) => Object.hasOwn(parameters, field.source))
          .map((field) => {
            const value = parameters[field.source];
            if (
              value !== null &&
              !isLongTransfer(value) &&
              !['string', 'number', 'boolean'].includes(typeof value)
            )
              throw new Error(
                '検索条件への引数は文字列・数値・真偽値にしてください: ' + field.source,
              );
            return [
              field.source,
              value === null ? null : isLongTransfer(value) ? value.$xteaLong : String(value),
            ];
          }),
      );
      let returned: ScriptParameters = { ...parameters, RETURN_CODE: '00' };
      let selected: NonNullable<ExecutionReply['selections']> = [];
      let message = '';
      let actionError = '';
      let repeated = false;
      let autoAfterQuery = false;
      let normalErrorReturn = false;
      // A detail child can open another XF100 prompt. Suspend, rather than close, the outer
      // listing frame so its offers, VM and last page survive the nested call/return.
      const outer = this.selectionState();
      this.resetSelection();
      this.selectionContract = { parameters, returned, graph: transfer };
      let closingSelectionGraphCaptured = false;
      const commitSelectionReturn = (value: ScriptParameters) => {
        const rules = this.selectionRules as RuleExecution | undefined;
        if (rules) {
          this.captureBeforeCheckpoint(rules, capture);
          closingSelectionGraphCaptured = true;
        }
        this.commitReturn(value, functionId);
      };
      try {
        for (;;) {
          this.selectionContract.parameters = parameters;
          this.selectionContract.returned = returned;
          const listing: Extract<ScriptDialog, { kind: 'selection' }> = {
            kind: 'selection',

            rowMode,
            multiple,
            allowNull: listButtons(this.document, fn).some(
              (button) => button.action === 'NULL' && button.enabled,
            ),
            buttons: listButtons(this.document, fn),
            selected,
            page: this.selectionPage,
            lastQuery: this.selectionLastQuery,
            filterDraft: this.selectionFilterDraft,
            metadata: applicationFilterMetadata(this.db, functionId, JSON.stringify(filters)),
            functionId,
            parameters: filters,
            title: fn.name,
            message,
            actionError,
            options: [],
            fields: [],
          };
          const waiting = this.dialog(listing, repeated);
          if (listing.page && !listing.page.hasMore && autoAfterQuery)
            this.autoProcessSingleRow(this.state.pending!.stepId, listing, listing.page);
          autoAfterQuery = false;
          const reply = await waiting;
          if (reply.action === 'selectionQuery') {
            if (reply.selections !== undefined) selected = structuredClone(reply.selections);
            try {
              await this.querySelection(listing, reply.query!, depth);
            } catch (error) {
              if (!(error instanceof SelectionInitialMessageError)) throw error;
              parameters = this.selectionContract.parameters;
              returned = this.selectionContract.returned;
              normalErrorReturn = returned.RETURN_CODE === '99';
              actionError = error.message;
              selected = [];
              repeated = true;
              continue;
            }
            actionError = '';
            selected = selected.filter(
              (selection) =>
                this.offered.get(this.rowKey(selection.key))?.revision === selection.revision,
            );
            // The read-rule VM belongs to this XF100 frame; callFunction replaces its Map.
            parameters = this.selectionContract.parameters;
            returned = this.selectionContract.returned;
            message = this.selectionContract.message ?? message;
            this.selectionContract.message = undefined;
            normalErrorReturn = returned.RETURN_CODE === '99';
            repeated = true;
            autoAfterQuery = true;
            continue;
          }
          parameters = this.selectionContract.parameters;
          returned = this.selectionContract.returned;
          message = this.selectionContract.message ?? message;
          this.selectionContract.message = undefined;
          if (reply.cancel) {
            commitSelectionReturn(returned);
            return { parameters, returnMap: returned, normalErrorReturn };
          }
          if (reply.action === 'selectionPrompt') {
            const field = fn.filters.find((item) => item.source === reply.source)!;
            const call = promptCall(field.options)!;
            const target = recordPromptFunction(this.document, call);
            // The validated live inputs are not the last executed query. Preserve them
            // before suspending the parent, including no-apply returns and mapping errors.
            // Keep its page/offers/read generation and retained rule VM untouched.
            const current: RecordValues = {
              ...applicationFilterMetadata(this.db, functionId, JSON.stringify(filters))
                .filterDefaults,
              ...JSON.parse(this.selectionLastQuery?.filters ?? '{}'),
              ...this.selectionFilterDraft,
              ...(reply.values as RecordValues),
            };
            this.selectionFilterDraft = current;
            const sent = {
              ...promptParameters(call, (source) => {
                const index = fn.filters.findIndex((filter) => filter.source === source);
                return index < 0
                  ? undefined
                  : (current[String(index)] as string | null | undefined);
              }),
              RETURN_TO: functionId,
            };
            const attempt = this.boundary();
            const failedBefore = this.failedChild;
            let mapped: ReturnType<typeof promptResult>;
            try {
              const child = await this.invoke(target.id, sent, depth + 1);
              this.guard();
              if (this.failedChild !== failedBefore)
                throw new Error(
                  String(child.returnMap.RETURN_MESSAGE ?? '候補の呼出に失敗しました。'),
                );
              // XF100's filter caller routes first, without adopting the child's map/code.
              // Normal 99 still routes; it only suppresses GET exchange. Exceptions differ.
              const routed = xf100ReturnTo(functionId, returned, child.returnMap.RETURN_TO);
              (this.selectionRules as RuleExecution | undefined)?.routeReturnTo(
                child.returnMap.RETURN_TO,
              );
              returned = routed.returnMap;
              if (routed.close) {
                this.endBoundary(attempt);
                commitSelectionReturn(returned);
                return { parameters, returnMap: returned, normalErrorReturn };
              }
              mapped = promptResult(call, child.returnMap, this.document, target, 'non99');
              message = String(child.returnMap.RETURN_MESSAGE ?? '');
              this.endBoundary(attempt);
            } catch (error) {
              this.endBoundary(attempt, true);
              if (this.stopped || this.terminalHostFailure || isTerminalHostError(error))
                throw error;
              this.failedChild = failedBefore;
              message =
                '候補の呼出を終了しました: ' +
                (error instanceof Error ? error.message : String(error));
              this.appendLog(message);
              repeated = true;
              continue;
            }
            const exchangedFilters = { ...current };
            let exchanged = false;
            for (const [index, item] of fn.filters.entries())
              if (
                Object.hasOwn(mapped, item.source) &&
                !optionTokens(item.options).some((option) =>
                  ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(option),
                )
              ) {
                exchangedFilters[String(index)] = mapped[item.source]!;
                exchanged = true;
              }
            if (exchanged) {
              this.selectionFilterDraft = undefined;
              this.selectionLastQuery = Object.assign({}, this.selectionLastQuery, {
                filters: JSON.stringify(exchangedFilters),
                offset: 0,
                more: undefined,
                refresh: randomUUID(),
              });
              this.selectionPage = undefined;
              this.selectionAllPage = undefined;
              this.selectionAllRefresh = undefined;
              this.selectionReadCount = 0;
              this.selectionReadKey = '';
              this.offered.clear();
              this.offeredOrder.clear();
              selected = [];
              repeated = false;
            } else repeated = true;
            continue;
          }
          const button =
            reply.action === 'selectionButton'
              ? listButtons(this.document, fn).find((item) => item.id === reply.source)
              : undefined;
          if (button?.action === 'EXIT') {
            commitSelectionReturn(returned);
            return { parameters, returnMap: returned, normalErrorReturn };
          }
          const linked = reply.action === 'selectionLink';
          actionError = '';
          if (linked || button) {
            const lastQuery = this.selectionLastQuery as
              | Parameters<typeof applicationList>[2]
              | undefined;
            this.selectionFilterDraft = {
              ...JSON.parse(lastQuery?.filters ?? '{}'),
              ...this.selectionFilterDraft,
              ...(reply.values as RecordValues),
            };
          }
          const buttonCall = button?.action === 'ADD' || button?.action.startsWith('CALL(');
          if (multiple && (linked || buttonCall) && reply.selections !== undefined)
            selected = structuredClone(reply.selections);
          if (
            linked ||
            buttonCall ||
            (rowMode === 'detail' && reply.selection && reply.action !== 'returnNull')
          ) {
            const attempt = this.boundary();
            const failedBefore = this.failedChild;
            const row = reply.selection && this.offered.get(this.rowKey(reply.selection.key));
            const table = promptTarget(this.document, { functionId, put: [], get: [] }, true).table;
            const column = linked
              ? fn.columns.find((item) => item.source === reply.source)!
              : undefined;
            // Offered row values are authoritative; browser values never enter the child's map.
            const target = linked
              ? {
                  functionId: listLinkedCall(column!.options)!.functionId,
                  parameters: listLinkedParameters(this.document, table, column!.options, row!),
                }
              : buttonCall
                ? button!.action === 'ADD'
                  ? { functionId: fn.attributes.DetailFunction!, parameters: {} }
                  : listCallTarget(button!.action)
                : {
                    functionId: fn.attributes.DetailFunction!,
                    parameters: selectionDetailParameters(
                      fn,
                      table,
                      row!,
                      parameters,
                      this.document,
                    ),
                  };
            if (linked) {
              const missing = listLinkedCall(column!.options)!.put.filter(
                (pair) => (row!.replyValues ?? row!.values)[pair.from] == null,
              );
              if (missing.length)
                actionError = '送信できない列: ' + missing.map((pair) => pair.from).join(', ');
            }
            // Preserve BYTEA column objects when processRow or LINKED copies a
            // row map into a child; row keys and mappings remain server-owned.
            const ownerRules = this.selectionRules;
            const rowRefs = row ? (this.offeredNativeColumns.get(row) ?? {}) : {};
            const childRefs: MapTransferRoots = Object.create(null);
            if (linked) {
              for (const pair of listLinkedCall(column!.options)!.put) {
                const ref = rowRefs[pair.from];
                if (!ref) continue;
                childRefs[pair.to] = ref;
                const dot = pair.to.indexOf('.');
                if (dot >= 0) childRefs[pair.to.slice(dot)] = ref;
              }
            } else if (!buttonCall && fn.attributes.ParmType === 'COLUMNS') {
              for (const [source, ref] of Object.entries(rowRefs))
                if (!Object.hasOwn(parameters, source) && Object.hasOwn(target.parameters, source))
                  childRefs[source] = ref;
            }
            for (const key of Object.keys(childRefs))
              target.parameters[key] = { $xteaByteArray: true };
            const graph =
              ownerRules && Object.keys(childRefs).length
                ? ownerRules.mapGraph(childRefs)
                : undefined;
            const transfer = graph
              ? {
                  ...graph,
                  parameters: { t: 'props' as const, v: { ...graph.parameters.v, ...childRefs } },
                  parametersMapId: undefined,
                }
              : undefined;
            const parentOffers = this.offered;
            const parentOrder = this.offeredOrder;
            const parentQuery = this.selectionQuery;
            this.offered = new Map();
            this.offeredOrder = new Map();
            let child;
            try {
              child = await this.invoke(target.functionId, target.parameters, depth + 1, transfer);
              if (transfer) ownerRules?.applyGraph(child.graph);
              this.guard();
              if (this.failedChild !== failedBefore)
                throw new Error(
                  String(child.returnMap.RETURN_MESSAGE ?? '子の処理が失敗しました。'),
                );
              this.endBoundary(attempt);
            } catch (error) {
              this.endBoundary(attempt, true);
              if (this.stopped) throw error;
              this.failedChild = failedBefore;
              // ADD/CALL source errors close the list; row/LINKED errors leave it usable.
              if (buttonCall) throw error;
              const failure =
                '子の処理を終了しました: ' +
                (error instanceof Error ? error.message : String(error));
              if (linked) actionError = failure;
              else message = failure;
              this.appendLog(failure);
              repeated = true;
              continue;
            } finally {
              this.offered = parentOffers;
              this.offeredOrder = parentOrder;
              this.selectionQuery = parentQuery;
            }
            const route = child.returnMap.RETURN_TO;
            // XF100 ADD/CALL/processRow: relist, then message, then adopt/route.
            // LINKED deliberately skips both the relist and message replacement.
            if (!linked && ['10', '20', '30'].includes(String(child.returnMap.RETURN_CODE))) {
              selected = [];
              this.selectionPage = undefined;
              this.selectionAllPage = undefined;
              this.selectionAllRefresh = undefined;
              this.selectionReadCount = 0;
              this.selectionReadKey = '';
              this.offered.clear();
              this.offeredOrder.clear();
              // Keep the filters/order, but a post-save relist starts at the first source row
              // in a new generation, not at the old continuation offset.
              const previousQuery = this.selectionLastQuery as
                | Parameters<typeof applicationList>[2]
                | undefined;
              this.selectionLastQuery = {
                ...previousQuery,
                ...(this.selectionFilterDraft
                  ? { filters: JSON.stringify(this.selectionFilterDraft) }
                  : {}),
                offset: 0,
                more: undefined,
                refresh: randomUUID(),
              };
              // Relist even when InitialListing otherwise defers the first search.
              this.suppressAutoOnNextRead = true;
              repeated = false;
              if (route != null) {
                // A routed close has no browser to perform the deferred refresh. Run
                // the same retained async reader now, BEFORE routing or row-map adoption,
                // so read-rule DB/session/map effects participate in the source close.
                try {
                  await this.querySelection(listing, this.selectionLastQuery, depth);
                } catch (error) {
                  // This is the list's re-read, not a recoverable row-child
                  // error. Its poisoned VM must reach the terminal XF100 owner.
                  if (this.stopped || buttonCall || error instanceof SelectionReadError)
                    throw error;
                  this.failedChild = failedBefore;
                  message =
                    '子の処理を終了しました: ' +
                    (error instanceof Error ? error.message : String(error));
                  this.appendLog(message);
                  repeated = true;
                  continue;
                }
                parameters = this.selectionContract.parameters;
                returned = this.selectionContract.returned;
                this.selectionContract.message = undefined;
                normalErrorReturn = returned.RETURN_CODE === '99';
                this.suppressAutoOnNextRead = false;
                repeated = true;
              }
            } else repeated = true;
            if (!linked) message = listChildMessage(child.returnMap);
            if (route != null) {
              // Only processRow adopts the child's map, after read rules have run.
              // ADD/CALL/LINKED route on the parent map.
              if (!buttonCall && !linked) {
                const rules = this.selectionRules as RuleExecution | undefined;
                if (rules) {
                  // invoke already applied the child graph before the relist. Copy its
                  // entry references, not its now-stale object contents, then serialize
                  // the adopted live map for both an immediate close and later redraw.
                  rules.mergeReturnMap(child.returnMap, child.graph?.returned);
                  parameters = rules.parameterMap();
                  returned = rules.returnMap();
                } else returned = { ...returned, ...child.returnMap };
                normalErrorReturn = child.returnMap.RETURN_CODE === '99';
              }
              const routed = xf100ReturnTo(functionId, returned, route);
              (this.selectionRules as RuleExecution | undefined)?.routeReturnTo(route);
              returned = routed.returnMap;
              if (routed.close) {
                commitSelectionReturn(returned);
                return { parameters, returnMap: returned, normalErrorReturn };
              }
            }
            continue;
          }
          returned = { ...returned, ...reply.values };
          (this.selectionRules as RuleExecution | undefined)?.mergeReturnMap(reply.values);
          // XF100 row column maps retain their actual XFByteArray objects. The
          // browser sends only a row key; resolve trusted VM references from the
          // offered snapshot and merge them into the graph, never from client data.
          if (
            !multiple &&
            reply.selection &&
            fn.attributes.ParmType === 'COLUMNS' &&
            this.selectionRules
          ) {
            const row = this.offered.get(this.rowKey(reply.selection.key));
            const refs = row ? (this.offeredNativeColumns.get(row) ?? {}) : {};
            const selected = Object.fromEntries(
              Object.entries(refs).filter(([source]) => Object.hasOwn(reply.values, source)),
            );
            const objects = Object.fromEntries(
              Object.keys(selected).map((source) => [source, { $xteaByteArray: true }]),
            );
            if (Object.keys(objects).length) {
              this.selectionRules.mergeReturnMap(objects, { t: 'props', v: selected });
              returned = { ...returned, ...objects };
            }
          }
          if (!multiple || reply.action === 'returnNull') {
            commitSelectionReturn(returned);
            return { parameters, returnMap: returned, normalErrorReturn };
          }
          selected = reply.selections!;
          const routed = xf100ReturnTo(functionId, returned, returned.RETURN_TO);
          (this.selectionRules as RuleExecution | undefined)?.routeReturnTo(returned.RETURN_TO);
          returned = routed.returnMap;
          if (routed.close) {
            commitSelectionReturn(returned);
            return { parameters, returnMap: returned };
          }
          message = '選択内容を確定しました。「閉じて戻る」で元の画面へ戻ります。';
          repeated = true;
        }
      } catch (error) {
        if (this.stopped) throw error;
        // Other action/child errors keep their existing owner semantics. Only
        // a terminal read failure follows XF100.cancelWithScriptException.
        if (!(error instanceof SelectionReadError)) throw error;
        // Close with 99 after rolling back shared work, just like XF110 reads.
        this.rollback();
        const message = error.message;
        // Native cancelWithScriptException displays its diagnostic before returning
        // 99. Keep it visible even if a caller ignores/replaces the child's Map.
        this.recordExceptionDiagnostic(message);
        if (error.snapshot) {
          capture(error.snapshot.graph);
          return { ...error.snapshot, normalErrorReturn: true };
        }
        return {
          parameters,
          returnMap: { ...returned, RETURN_CODE: '99' },
          normalErrorReturn: true,
        };
      } finally {
        try {
          const rules = this.selectionRules as RuleExecution | undefined;
          if (rules && !closingSelectionGraphCaptured && !this.terminalHostFailure)
            capture(rules.mapGraph());
        } finally {
          this.closeSelectionRules();
          Object.assign(this, outer);
        }
      }
    }
    if (fn.type !== 'XF000') throw new Error('この呼出経路で未対応の機能タイプです: ' + fn.type);
    const timerOption = fn.attributes.TimerOption ?? '';
    const timerProblem = timerOptionProblem(timerOption);
    if (timerProblem) throw new Error(timerProblem);
    const timerDefinition = parseTimerOption(timerOption);
    const consoleMode = timerDefinition.kind === 'none' ? undefined : timerDefinition.kind;
    if (consoleMode) {
      if (depth) {
        const atomic = TableEvaluators.inOperation(this.db);
        if (this.previewDepth && !this.dirty && !atomic) throw new TimerPreviewBoundaryError();
        if (this.dirty || this.previewDepth || atomic || isTransactionCheckpointProhibited(this.db))
          throw new Error('未確定の親処理があるため子のタイマー・コンソールを開けません。');
      }
      this.consoleDepth = depth;
      this.consoleRouted = false;
      this.consoleReturnToMenu = false;
      this.activeConsoleStep = undefined;
      const initialMessage = boundedConsoleText(
        fn.attributes.TimerMessage ||
          (consoleMode === 'schedule'
            ? '指定時刻に実行します。開始を押してください。'
            : '開始を押すと処理を実行します。'),
      );
      const initialLines = initialMessage.text.split('\n');
      const lineLimit = this.timerLimits.lines ?? 200;
      this.state = {
        ...this.state,
        console: {
          title: fn.name,
          mode: consoleMode,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          lines: initialLines.slice(-lineLimit),
          omitted: initialMessage.omittedLines + Math.max(0, initialLines.length - lineLimit),
          ...(this.consoleProcessOmitted ? { processOmitted: this.consoleProcessOmitted } : {}),
          executed: false,
          ...(consoleMode === 'schedule'
            ? {
                schedule: {
                  time: timerOption,
                  repeat: true,
                  runNow: false,
                  runOnOffDays: false,
                  armed: false,
                  generation: ++this.timerGeneration,
                  serverNow: this.timerClock(),
                },
              }
            : {}),
        },
      };
      if (!(await this.nextConsoleTick())) {
        return {
          parameters,
          returnMap: {
            ...parameters,
            RETURN_CODE: consoleMode === 'console' ? '01' : '00',
            ...(this.consoleReturnToMenu ? { RETURN_TO: 'MENU' } : {}),
          },
        };
      }
      this.consoleLine('処理を開始しました。');
    }
    const scripts =
      ('status' in prepared ? undefined : prepared.scripts) ??
      fn.scripts.filter((script) => script.event === 'execute' && script.attributes.Hold !== 'T');
    const shared = scriptFunctionsText(this.document.scripts);
    const rawSource = startScriptSource(scripts, shared);
    const source = rawSource === undefined ? undefined : compatibleScript(rawSource);
    const hasScript = source !== undefined;
    const repeatedScript =
      consoleMode === 'schedule' && source !== undefined ? xf000TimerProgram(source) : undefined;
    const vm = await newAsyncContext();
    vm.runtime.setMemoryLimit(16 * 1024 * 1024);
    vm.runtime.setMaxStackSize(256 * 1024);
    const stepMs =
      consoleMode === 'schedule'
        ? (this.timerLimits.stepMs ?? SCRIPT_STEP_BUDGET_MS)
        : SCRIPT_STEP_BUDGET_MS;
    let deadline = Date.now() + stepMs;
    let pendingHostControls = 0;
    // Asyncify may still unwind the parent after the synchronous prefix of a
    // child launch. That host work (including a large record load) is not OPEN
    // guest execution. Cancellation stays interruptible while the host owns it.
    let interrupted = false;
    vm.runtime.setInterruptHandler(() => {
      if (this.stopped) return true;
      if (pendingHostControls !== 0) return false;
      return (interrupted ||= Date.now() > deadline);
    });
    const noteWrite = () => {
      if (!isOfferProjection(this.db)) this.markWrite();
    };
    const methods = sessionApi(this.db, this.document, undefined, noteWrite);
    const evaluators = new TableEvaluators(
      this.db,
      this.document,
      functionId,
      noteWrite,
      undefined,
      this.statementTurn,
    );
    // Only the original protected-field denial escaping the rule is terminal.
    let protectedRead: QuickJSHandle | undefined;
    const evaluatorBridge = vm.newFunction('__evaluator', (request) =>
      this.hostTurn(() => {
        if (this.serviceTurn) refuseServiceOperation('TableEvaluator');
        const input = JSON.parse(primitiveGuestString(vm, request)) as EvaluatorRequest;
        if (input.action !== 'abort') this.guard();
        try {
          return vm.newString(JSON.stringify(evaluators.request(input)));
        } catch (error) {
          if (!(error instanceof ProtectedFieldReadError)) throw error;
          const exception = vm.newError(error.message);
          try {
            using message = vm.newString(error.message);
            vm.unwrapResult(
              vm.callFunction(protectedRead!, vm.undefined, [exception, message]),
            ).dispose();
            return { error: exception };
          } catch (registrationError) {
            exception.dispose();
            throw registrationError;
          }
        }
      }),
    );
    const sessionBridge = vm.newFunction('__session', (request) =>
      this.hostTurn(() => {
        this.guard();
        evaluators.assertActive();
        const input = JSON.parse(primitiveGuestString(vm, request)) as {
          name: string;
          args: unknown[];
        };
        if (!Object.hasOwn(methods, input.name))
          throw terminalHostError(new Error('未対応のSession APIです: ' + input.name));
        if (this.serviceTurn) assertServiceSessionMethod(input.name);
        const began = Date.now();
        const response = vm.newString(JSON.stringify(methods[input.name]!(...input.args)));
        // A thrown refusal/argument error earns no host-time credit.
        if (
          [
            'executeProgram',
            'browseFile',
            'editFile',
            'sendMail',
            'requestWebService',
            'createWebServiceRequest',
            'getAddressFromZipNo',
          ].includes(input.name)
        )
          deadline += Date.now() - began;
        return response;
      }),
    );
    const tableBridge = vm.newFunction('__table', (request) =>
      this.hostTurn(() => {
        this.guard();
        evaluators.assertActive();
        const input = JSON.parse(primitiveGuestString(vm, request)) as OperatorRequest;
        return vm.newString(
          JSON.stringify(
            dispatchTableOperator(
              this.db,
              this.document,
              input,
              functionId,
              () => evaluators.noteWrite(),
              this.statementTurn,
            ),
          ),
        );
      }),
    );
    const evaluatorCompileBridge = vm.newFunction('__evaluatorCompile', (source) =>
      this.hostTurn(() => {
        this.guard();
        evaluators.assertActive();
        return vm.newString(
          JSON.stringify(
            evaluators.program(JSON.parse(vm.getString(source)) as EvaluatorProgramRequest),
          ),
        );
      }),
    );
    const dynamicProgramBridge = vm.newFunction('__dynamicProgram', (source) =>
      this.hostTurn(() => {
        this.guard();
        evaluators.assertActive();
        // XF000.executeScript appends the native suffix even to an empty body.
        return vm.newString(
          JSON.stringify(
            xf000DynamicProgram(JSON.parse(primitiveGuestString(vm, source)), shared, functionId),
          ),
        );
      }),
    );
    let cancelled = false;
    let caughtScriptError: string | undefined;
    let cancellationMessage = '';
    const activity = executionActivityScope();
    const controlBridge = vm.newAsyncifiedFunction('__control', (request) => {
      // Refused calls must not suspend or replenish the guest's budget.
      const input = this.hostTurn(() => {
        this.guard();
        evaluators.assertActive();
        const input = JSON.parse(primitiveGuestString(vm, request)) as {
          action: string;
          args: unknown[];
        };
        if (this.externalScript && isExternalScriptInteraction(input.action, input.args))
          throw externalScriptInteraction();
        if (isOfferProjection(this.db))
          throw terminalHostError(new Error('Webの画面表示中は対話・子処理を実行できません。'));
        if (this.serviceTurn && !['call', 'sessionCall', 'cancel'].includes(input.action))
          refuseServiceOperation(input.action);
        if (evaluators.inOperation && ['commit', 'rollback'].includes(input.action))
          throw new Error('TableEvaluatorの更新ルール内では取引の確定・取消はできません。');
        return input;
      });
      const began = Date.now();
      pendingHostControls++;
      return (async () => {
        let completed = false;
        try {
          // XF000.cancelWithMessage marks errorHasOccured but does not throw
          // or interrupt the remaining script (XF000.java:571–577,616–627).
          let result: unknown;
          if (input.action === 'cancel') {
            cancelled = true;
            cancellationMessage = String(input.args[0] ?? '');
            if (cancellationMessage) {
              this.appendLog(cancellationMessage);
              if (consoleMode) this.consoleLine(cancellationMessage);
            }
            // XF000.commit delegates unconditionally (538–543), even after
            // cancellation and on later ticks. Only uncommitted work is rolled back.
            result = null;
          } else if (progressControl(activity, input, true)) {
            await yieldActivityProgress(activity, input.action === 'progressTick');
            result = null;
          } else {
            recordActivityLine(activity, input.action, input.args);
            result = await this.control(input, depth, functionId);
          }
          this.guard();
          const response = vm.newString(JSON.stringify(result));
          completed = true;
          return response;
        } catch (error) {
          this.rememberHostFailure(error);
          throw error;
        } finally {
          pendingHostControls--;
          // Pause only elapsed successful host work, never renew guest time.
          // Handler validation/argument errors and quota refusals earn no credit.
          if (completed) deadline += Date.now() - began;
        }
      })();
    });
    const refuseTransport = vm.newFunction('__refuseGuestTransport', (detail) =>
      this.hostTurn(() => {
        throw terminalHostError(
          new Error(
            'Webのスクリプト転送ではこの値を読み取れません: ' + primitiveGuestString(vm, detail),
          ),
        );
      }),
    );
    const adapterRefusal = vm.newFunction('__adapterRefusal', (error) => {
      this.rememberHostFailure(terminalHostError(adapterTransferError(vm, error)));
    });
    const bridges = [
      sessionBridge,
      tableBridge,
      evaluatorBridge,
      evaluatorCompileBridge,
      dynamicProgramBridge,
      controlBridge,
      refuseTransport,
      adapterRefusal,
      vm.undefined, // Legacy AC recovery is only installed in the shipped SubList VM.
    ] as const;
    let errorReader: QuickJSHandle | undefined;
    let owner: QuickJSHandle | undefined;
    try {
      const unwrap = (result: ReturnType<QuickJSContext['evalCode']>, label: string) => {
        if (this.terminalHostFailure) {
          if (result.error) result.error.dispose();
          else result.value.dispose();
          evaluators.abortPending();
          throw this.terminalHostFailure;
        }
        if (interrupted) {
          (result.error ?? result.value).dispose();
          evaluators.abortPending();
          throw new RuleVMError('interrupted');
        }
        if (result.error) {
          let error: { name?: string; message?: string } = {};
          try {
            if (protectedRead) {
              const match = vm.callFunction(protectedRead, vm.undefined, result.error);
              if (match.error) match.error.dispose();
              else {
                using message = match.value;
                if (vm.typeof(message) === 'string') {
                  evaluators.abortPending();
                  throw terminalHostError(new StorageError(vm.getString(message), 422));
                }
              }
            }
            if (errorReader) error = readGuestError(vm, errorReader, result.error);
          } finally {
            result.error.dispose();
          }
          // An interrupted guest may never run TableEvaluator.write's catch.
          // Host unwind precedes invokeFunction's ancestor-savepoint rollback.
          evaluators.abortPending();
          if (error.name === 'InternalError')
            throw new RuleVMError(error.message ?? 'スクリプトエンジンを中断しました。');
          throw new Error(
            functionId + ' / ' + label + ': ' + (error.message ?? 'スクリプトエラー'),
          );
        }
        try {
          evaluators.assertActive();
        } catch (error) {
          result.value?.dispose();
          throw error;
        }
        return result.value;
      };
      try {
        owner = createXf000VmOwner(
          vm,
          functionId,
          Object.keys(methods),
          parameters,
          transfer,
          bridges,
          unwrap,
          undefined,
          {
            db: this.db,
            document: this.document,
            evaluators,
            statementTurn: this.statementTurn,
            turn: (run) =>
              this.hostTurn(() => {
                this.guard();
                return run();
              }),
          },
        ).command;
        using errorCommand = vm.newString('errorReader');
        errorReader = unwrap(vm.callFunction(owner, vm.undefined, errorCommand), 'environment');
        using protectedCommand = vm.newString('protectedRead');
        protectedRead = unwrap(
          vm.callFunction(owner, vm.undefined, protectedCommand),
          'environment',
        );
      } finally {
        for (const bridge of bridges) bridge.dispose();
      }
      const command = (name: string) => {
        using action = vm.newString(name);
        return unwrap(vm.callFunction(owner!, vm.undefined, action), name);
      };
      const readSnapshot = (...updates: string[]) =>
        readXf000Snapshot(this.db, vm, command, updates);
      let stickyError = false;
      for (;;) {
        // A clean parent can carry an uncommitted in-memory session draft into a
        // child timer. The tick must leave that baseline unchanged unless it
        // explicitly commits/rolls back, in which case the new checkpoint governs.
        const tickSession = consoleMode === 'schedule' ? structuredClone(this.session) : undefined;
        const tickCheckpointRevision = this.sessionCheckpointRevision;
        if (consoleMode === 'schedule') {
          this.operations = 0;
          deadline = Date.now() + stepMs;
        }
        if (repeatedScript) {
          unwrap(
            await callGuestAsync(
              vm,
              owner,
              ['timer', repeatedScript.text, repeatedScript.names],
              'timer script',
            ),
            'timer script',
          ).dispose();
        } else {
          try {
            if (source !== undefined)
              unwrap(
                await vm.evalCodeAsync(
                  activity && !this.serviceTurn && !consoleMode
                    ? cooperativeScript(source)
                    : source,
                  'execute script',
                ),
                'execute script',
              ).dispose();
          } catch (error) {
            // Direct and child XF000.execute return Map99 for ordinary script
            // exceptions (XF000.java:349–357,579–627). Console, external stop
            // and actual host/VM failures remain separate.
            if (
              this.serviceTurn ||
              consoleMode ||
              this.stopped ||
              this.failedChild ||
              this.previewDepth ||
              TableEvaluators.inOperation(this.db) ||
              isTransactionCheckpointProhibited(this.db) ||
              evaluators.failure ||
              isTerminalHostError(error) ||
              error instanceof RuleVMError
            )
              throw error;
            this.guard();
            this.authorize?.('dispatch');
            caughtScriptError = error instanceof Error ? error.message : String(error);
            this.recordExceptionDiagnostic(caughtScriptError);
            cancelled = true;
          }
        }
        {
          let raw = readSnapshot(cancelled && !consoleMode ? 'returnCode' : '');
          // A child 99 affects the eventual status, but must not repair a malformed
          // return Map written by the caller (for ordinary and console frames).
          validateReturnMap(raw.returnMap, functionId);
          if (this.normalCallErrors.has(depth)) raw.returnMap.RETURN_CODE = '99';
          if (this.serviceTurn && (cancelled || raw.returnMap.RETURN_CODE === '99'))
            refuseServiceOperation('異常終了・取消');
          if (consoleMode) {
            if (cancelled) stickyError = true;
            const message = raw.returnMap.RETURN_MESSAGE;
            // XF000.runScript:754–776 consumes a nonempty business message
            // before its default error/success summary, irrespective of cancellation.
            if (hasScript && message != null && message !== '') {
              this.consoleLine(listChildMessage(raw.returnMap));
              raw = readSnapshot('removeMessage');
              validateReturnMap(raw.returnMap, functionId);
            } else if (hasScript) {
              this.consoleLine(
                raw.returnMap.RETURN_CODE === '99' || stickyError
                  ? '処理は異常終了しました。'
                  : '処理は正常に完了しました。',
              );
            }
            if (this.normalCallErrors.has(depth)) raw.returnMap.RETURN_CODE = '99';
            if (raw.returnMap.RETURN_CODE === '99') stickyError = true;
            if (
              !cancelled &&
              ((consoleMode === 'schedule' &&
                (this.dirty ||
                  !isDeepStrictEqual(
                    this.session,
                    this.sessionCheckpointRevision === tickCheckpointRevision
                      ? tickSession
                      : this.checkpoint,
                  ))) ||
                (consoleMode !== 'schedule' && this.dirty && raw.returnMap.RETURN_CODE !== '99'))
            )
              throw new Error(
                '未確定の変更を取り消しました。処理定義でinstance.commit()を実行してください。',
              );
          } else if (raw.returnMap.RETURN_MESSAGE != null && raw.returnMap.RETURN_MESSAGE !== '') {
            this.appendLog(listChildMessage(raw.returnMap));
            if (this.state.logs.length > 200) this.deleteLog(0);
          }
          capture(raw.graph);
          // XF000 normal 99 ordinarily rolls back shared pending work. Inside an atomic/preview
          // owner, invokeFunction's existing boundary discards only this child's work and returns
          // its Map (including RETURN_TO). This is automatic close, not an explicit checkpoint;
          // guest commit/rollback still use the unchanged guards above.
          if (
            (raw.returnMap.RETURN_CODE === '99' || (consoleMode && cancelled)) &&
            !TableEvaluators.inOperation(this.db) &&
            !this.previewDepth &&
            !isTransactionCheckpointProhibited(this.db)
          )
            this.rollback();
          if (consoleMode) {
            this.unpinTick(this.activeConsoleStep);
            this.activeConsoleStep = undefined;
            if (consoleMode === 'schedule') {
              // Keep ancestor ticks pinned while retiring this completed tick's journal.
              this.trimReplies([...this.replies.keys()].at(-1));
            }
            this.state = { ...this.state, console: { ...this.state.console!, executed: true } };
            const schedule = this.state.console!.schedule;
            // A stopped tick cannot restart before it returns to an idle console.
            // Frame restoration may assign a fresh generation without stopping it.
            if (!this.consoleRouted && schedule?.armed) {
              if (schedule.repeat) {
                const target = this.timerTarget(
                  schedule.time,
                  schedule.repeat,
                  schedule.runOnOffDays,
                );
                this.updateTimer({ target });
                this.consoleLine('次回の実行予定: ' + new Date(target).toISOString());
                this.resetTimerExpiry(true);
              } else {
                this.updateTimer({
                  armed: false,
                  generation: ++this.timerGeneration,
                  target: undefined,
                });
                this.consoleLine('タイマーを停止しました。');
              }
            }
            if (this.consoleRouted) {
              const routedSchedule = this.state.console!.schedule;
              if (routedSchedule?.armed) {
                this.updateTimer({
                  armed: false,
                  generation: ++this.timerGeneration,
                  target: undefined,
                });
                this.consoleLine('タイマーを停止しました。');
              }
            } else if (await this.nextConsoleTick()) {
              this.consoleLine('処理を開始しました。');
              continue;
            }
            if (this.consoleReturnToMenu || (stickyError && raw.returnMap.RETURN_CODE !== '99')) {
              // Human idle time is not guest CPU time; close gets its own budget.
              deadline = Date.now() + stepMs;
              const closeActions = [
                ...(this.consoleReturnToMenu ? ['returnToMenu'] : []),
                ...(stickyError && raw.returnMap.RETURN_CODE !== '99' ? ['returnCode'] : []),
              ];
              raw = readSnapshot(...closeActions);
              validateReturnMap(raw.returnMap, functionId);
              capture(raw.graph);
            }
          }
          return {
            parameters: readCallWireParameters(raw.parameters),
            returnMap: readCallWireParameters(raw.returnMap),
            normalErrorReturn: raw.returnMap.RETURN_CODE === '99',
            caughtScriptError,
          };
        }
      }
    } finally {
      this.normalCallErrors.delete(depth);
      try {
        evaluators.close();
      } finally {
        owner?.dispose();
        errorReader?.dispose();
        protectedRead?.dispose();
        vm.dispose();
      }
    }
  }
}
