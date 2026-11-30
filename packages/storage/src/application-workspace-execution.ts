import { randomUUID } from 'node:crypto';
import type { ExecutionActivity } from './execution-activity';
import { isDeepStrictEqual } from 'node:util';
import {
  batchButtons,
  isHeaderTreeAction,
  filterInitialValue,
  listButtons,
  optionTokens,
  promptCall,
  recordPromptFunction,
  listLinkedCall,
  nativeXf200ByteaCompanionSource,
  sourceField,
  xf100SelectionMode,
  type AppPage,
  type AggregateAdditionInput,
  type AggregateWrite,
  type ExecutionReply,
  type RecordValues,
  type ExecutionState,
  type ScriptParameters,
} from '@xtea/model';
import {
  BorrowedXf000Execution,
  type BorrowedRecordReference,
  type RetainedAggregateAction,
  type BorrowedConsoleOffer,
  type BorrowedXf000Options,
  type BorrowedXf000Outcome,
  type ExecutionFrame,
  type ExecutionFrameObserver,
} from './application-execution';
import { isTerminalHostError, retireBorrowedWait, StorageError, terminalHostError } from './errors';
import { publicExecutionResult } from './application-map-transfer';
import { applicationExcelOutput } from './application-excel-output';
import type { OutputAssetResolver } from './runtime-output-assets';
import type { WorkspaceCommitReceipt } from './application-workspace-port';
import type { WorkspaceMergeConflict } from './application-workspace-port';

const unavailable = (..._args: unknown[]): never => {
  throw new StorageError('このワークスペース実行では使用できない操作です。', 422);
};
function response<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

type Pending = NonNullable<ExecutionState['pending']>;

/** Direct paths use the original DTOs but name a retained aggregate step.
 * The body is part of the attempt identity, even when some defaults have to
 * be resolved from the current offer. Never rebuild it on replay. */
export type DirectAggregateCommand = { stepId: string } & (
  | { action: 'check' | 'save' | 'delete'; draft: AggregateWrite }
  | { action: 'approval'; approvalId: string; revision: string; approve: boolean }
  | {
      action: 'row';
      key: RecordValues;
      revision: string;
      rows?: AggregateWrite['rows'];
      row: NonNullable<ExecutionReply['row']>;
    }
  | { action: 'add'; input: AggregateAdditionInput }
  | { action: 'reload'; key: RecordValues }
  | { action: 'close' }
);
export type WorkspaceReply =
  | ExecutionReply
  | import('@xtea/model').RetainedAggregateRemovalReply
  | import('@xtea/model').RetainedAggregateRemovalRequest
  | import('@xtea/model').RetainedAggregateCheckRequest;

function validateWorkspaceControlEdits(
  dialog: Pending['dialog'],
  input: WorkspaceReply,
  document: BorrowedXf000Options['document'],
) {
  if (!('cancel' in input) || input.cancel || !('values' in input)) return;
  if (dialog.kind === 'record') {
    const byteaCompanions = new Set<string>();
    const fn = document.functions.find(
      (candidate) => candidate.id === dialog.functionId && candidate.type === 'XF200',
    );
    const table = fn && document.tables.find((candidate) => candidate.id === fn.table);
    if (fn && table) {
      const binaryInputs = 'binaryInputs' in input ? (input.binaryInputs ?? []) : [];
      const choiceItems = 'recordChoiceItems' in input ? (input.recordChoiceItems ?? {}) : {};
      for (const [source, control] of Object.entries(dialog.controls)) {
        const field = sourceField(document, table, source)?.field;
        if (
          field?.type !== 'BYTEA' ||
          !control.enabled ||
          !control.editable ||
          !Object.hasOwn(input.values, source) ||
          !Object.hasOwn(dialog.values, source) ||
          (!binaryInputs.includes(source) &&
            isDeepStrictEqual(dialog.values[source], input.values[source]))
        )
          continue;
        const id = field.attributes.ByteaTypeField;
        const companion = id && nativeXf200ByteaCompanionSource(document, fn, table, id);
        if (
          companion &&
          companion !== source &&
          Object.hasOwn(input.values, companion) &&
          !Object.hasOwn(choiceItems, companion)
        )
          byteaCompanions.add(companion);
      }
    }
    for (const [source, value] of Object.entries(input.values)) {
      const control = dialog.controls[source];
      if (
        control &&
        (!control.enabled || !control.editable) &&
        !byteaCompanions.has(source) &&
        !isDeepStrictEqual(dialog.values[source], value)
      )
        throw new StorageError('この入力項目は変更できません。', 422, source);
    }
  } else if (dialog.kind === 'batch' && dialog.stage === 'edit' && 'edits' in input) {
    for (const edit of input.edits ?? []) {
      const index = dialog.rows.findIndex((row) => isDeepStrictEqual(row.key, edit.key));
      if (index < 0) continue;
      for (const [source, value] of Object.entries(edit.values))
        if (
          dialog.editable[index]?.[source] === false &&
          !isDeepStrictEqual(dialog.rows[index]?.values[source], value)
        )
          throw new StorageError('この入力項目は変更できません。', 422, source);
    }
  }
}

type QueryPageInput = NonNullable<ExecutionReply['query']>;
export type WorkspaceQueryResult =
  | AppPage
  | { kind: 'closed' }
  | ({ kind: 'checkpoint-conflict' } & NonNullable<ExecutionState['checkpointConflict']>);

function headerPresentation(
  dialog: NonNullable<Parameters<NonNullable<BorrowedXf000Options['header']>>[0]['dialog']>,
): Pending['dialog'] {
  if (dialog.kind !== 'unloaded-after-catch') return dialog;
  const { parameters: _privateMap, ...display } = dialog;
  return { ...display, buttons: display.buttons.filter(({ action }) => action === 'EXIT') };
}

/** Host-only transport from retained HTTP steps to the borrowed owner graph. */
export class WorkspaceExecution {
  state: ExecutionState;
  readonly runtimeIdleAggregate = false;
  #deliveryFailure?: Error;
  get disposalFailure() {
    return this.#deliveryFailure ?? this.#run.disposalFailure;
  }
  outputExcel(
    input: Parameters<typeof applicationExcelOutput>[2],
    resolveImage: OutputAssetResolver,
  ) {
    this.assertPresentation();
    const pending = this.state.pending;
    if (
      this.#historyExpired ||
      this.state.status !== 'waiting' ||
      !pending ||
      pending.stepId !== input.stepId
    )
      throw new StorageError('この出力要求は終了しています。', 409);
    if (!('functionId' in pending.dialog))
      throw new StorageError('この画面ではExcel出力を利用できません。', 422);
    this.#authorize('dispatch', pending.dialog.functionId);
    const { dialog } = pending;
    const loaded = this.#loadedList?.stepId === pending.stepId ? this.#loadedList.page : undefined;
    const output = applicationExcelOutput(
      this.#document,
      dialog.kind === 'batch' && dialog.stage === 'main' && dialog.page && loaded
        ? { ...dialog, page: loaded }
        : dialog,
      input,
      dialog.kind === 'selection' && dialog.page ? (loaded ?? dialog.page) : undefined,
      resolveImage,
    );
    if (this.#run.recordOutputWarnings(output.warnings))
      this.#set({ logs: this.#run.processLogs(true) }, false);
    return output;
  }
  releaseOutputs() {
    if (!this.hasDetachedTimer) this.#run.releaseReportOutputs();
  }

  output(id: string) {
    if (
      this.#historyExpired ||
      this.state.status !== 'completed' ||
      !this.state.outputs?.some((item) => item.id === id)
    )
      throw new StorageError('出力ファイルが見つかりません。', 404);
    const output = this.#run.reportOutput(id);
    if (!output) throw new StorageError('出力ファイルが見つかりません。', 404);
    return output;
  }
  readonly query = unavailable; // the legacy in-process synchronous API cannot suspend on conflict
  readonly #hostChoices = new Map<string, { step: string; path: string; validate: () => void }>();
  readonly #referenceQueries = new Map<
    string,
    {
      functionId: string;
      referenceId: string;
      reference: BorrowedRecordReference;
    }
  >();

  hostChooserField(stepId: string, key: string) {
    this.assertPresentation();
    const pending = this.state.pending;
    if (
      this.state.status !== 'waiting' ||
      pending?.stepId !== stepId ||
      pending.dialog.kind !== 'input'
    )
      throw new StorageError('この入力要求は終了しています。', 409);
    const field = pending.dialog.fields.find((item) => item.key === key);
    if (!field?.chooser || field.type !== 'ALPHA' || !field.editable || field.area === -1)
      throw new StorageError('この項目ではホストを選択できません。', 422);
    return field.chooser;
  }

  rememberHostChoice(step: string, field: string, path: string, validate: () => void) {
    this.#hostChoices.set(field, { step, path, validate });
  }
  #console?: BorrowedConsoleOffer;
  #wake?: ReturnType<typeof setTimeout>;
  #timerWork?: Promise<unknown>;
  #releaseTimer?: () => void;
  #modalResult?: ExecutionState;
  #retiringTimers = false;
  #timerRetirement?: Promise<void>;
  #historyExpired = false;

  /** True when DELETE retired a checkpoint conflict rather than cancelling ordinary work. */
  get retiredOnConflict() {
    return this.#retiredOnConflict;
  }

  get hasDetachedTimer() {
    return (
      this.#wake !== undefined ||
      this.#releaseTimer !== undefined ||
      (this.#modalResult !== undefined && this.#timerRetirement !== undefined)
    );
  }

  expireReplayHistory() {
    if (this.#historyExpired) return;
    this.#historyExpired = true;
    this.#replies.clear();
    this.#directAggregateAttempts.clear();
    this.#retryAttempts.clear();
    this.#queries.clear();
    this.#originalConflict = undefined;
    this.#run.expireConsoleReplay();
  }
  readonly hostActor: string;
  observer?: ExecutionFrameObserver;
  activity?: ExecutionActivity;
  readonly #frames: ExecutionFrame[] = [];
  readonly #run: BorrowedXf000Execution;
  readonly #document: BorrowedXf000Options['document'];
  readonly #authorize: BorrowedXf000Options['authorize'];
  #next = response<ExecutionState>();
  #reply?: { reject: (error: unknown) => void; send: (input: WorkspaceReply) => void };
  readonly #replies = new Map<string, { input: WorkspaceReply; result: Promise<ExecutionState> }>();
  readonly #directAggregateAttempts = new Map<
    string,
    {
      input: DirectAggregateCommand;
      result: Promise<ExecutionState>;
      latest: Promise<ExecutionState>;
      retries: Map<string, { checkpointId: string; result: Promise<ExecutionState> }>;
    }
  >();
  #queryDispatch = false;
  #initialReadFault?: { stepId: string; scopedRefusal?: string };
  #loadedList?: { stepId: string; page: AppPage };
  #queries = new Map<
    string,
    { functionId: string; query: QueryPageInput; result: Promise<WorkspaceQueryResult> }
  >();
  #autoSelection?: { stepId: string; result: Promise<ExecutionState> };
  #conflict?: WorkspaceMergeConflict;
  #originalConflict?: ExecutionState;
  readonly #retryAttempts = new Map<
    string,
    { checkpointId: string; result: Promise<ExecutionState> }
  >();
  #cancelRequest?: string;
  #cancelled?: string;
  // Host-only: DELETE retired a checkpoint conflict (RV-21), which is not an
  // ordinary cancel. Publicly both read `cancelled`.
  #retiredOnConflict = false;
  readonly #clock: BorrowedXf000Options['consoleClock'];

  constructor(
    options: Pick<
      BorrowedXf000Options,
      | 'document'
      | 'workspace'
      | 'coordinator'
      | 'independentOperators'
      | 'bindRoot'
      | 'classifyOperator'
      | 'publicRaw'
      | 'authorize'
      | 'consoleClock'
      | 'bindDetachedTimer'
      | 'parent'
      | 'reports'
      | 'assertAggregateOffer'
      | 'reserveRecordNumbers'
      | 'reserveBatchNumbers'
      | 'getNextNumber'
      | 'sessionNumbers'
      | 'nativeFunctionCloseObserver'
      | 'generatedListReadGuard'
      | 'externalScript'
    > & { hostActor?: string },

    functionId: string,
    input: ScriptParameters,
    private readonly finished: (state: ExecutionState) => void,
    receiptAccepted: (receipt: WorkspaceCommitReceipt) => void,
    private readonly claimTimer?: () => (() => void) | undefined,
    private readonly timerFinished?: (acknowledgeDisposal?: boolean) => void,
  ) {
    this.hostActor = options.hostActor ?? '';
    this.#clock = options.consoleClock;
    this.#document = options.document;
    this.#authorize = options.authorize;
    this.state = {
      id: randomUUID(),
      functionId,
      status: 'running',
      commits: 0,
      logs: [],
      sequence: 0,
    };
    this.#run = new BorrowedXf000Execution(
      {
        ...options,
        workspace: true,
        activity: () => this.activity,
        aggregateGridDrafts: true,
        acknowledgeCancellation: () => {
          this.#cancelled ??= this.#cancelRequest;
          return this.#cancelled !== undefined;
        },
        receiptAccepted: (receipt) => {
          this.#set({ commits: this.state.commits + 1 }, false);
          try {
            receiptAccepted(receipt);
          } catch (error) {
            throw (this.#deliveryFailure = terminalHostError(error));
          }
        },
        frameObserver: {
          enter: (frame) => {
            this.#frames.push(frame);
            try {
              this.observer?.enter(frame);
            } catch (error) {
              this.#frames.pop();
              throw error;
            }
          },
          leave: (frame) => {
            this.#frames.pop();
            this.observer?.leave(frame);
          },
        },
        aggregate: ({ stepId, dialog }) =>
          this.#present<RetainedAggregateAction>(
            stepId,
            dialog,
            (reply) => {
              if ('approve' in reply) return unavailable();
              if ('cancel' in reply && reply.cancel)
                return { kind: reply.source === 'MENU' ? 'menu' : 'exit' };
              if (dialog.closingAfterDeleteVeto) {
                const operations = new Map([
                  ['delete', 'DELETE'],
                  ['aggregateRemove', 'REMOVE_ROW'],
                  ['check', 'CHECK'],
                  ['save', 'UPDATE'],
                  ['aggregateReload', 'RELOAD'],
                  ['aggregateOutput', 'OUTPUT'],
                  ['aggregateAddition', 'ADD_ROW'],
                  ['aggregateRow', 'ADD_ROW'],
                  ['aggregateRowPrepare', 'ADD_ROW'],
                  ['aggregateRowDiscard', 'ADD_ROW'],
                  ['prompt', 'PROMPT_CALL'],
                  ['batchPrompt', 'PROMPT_CALL'],
                ]);
                const operation = operations.get(reply.action ?? '');
                return operation ? { kind: 'after-veto', operation } : unavailable();
              }
              if (
                'aggregate' in reply &&
                reply.aggregate?.rows.some((row) => row.operation === 'delete') &&
                !dialog.operations?.remove
              )
                return unavailable();
              if (reply.action === 'aggregateReload') return { kind: 'reload' };
              if (reply.action === 'delete' && reply.aggregate) {
                if (
                  !dialog.operations?.delete ||
                  (reply.source !== undefined &&
                    !dialog.buttons?.some(
                      ({ id, action, enabled }) =>
                        id === reply.source && action === 'DELETE' && enabled,
                    ))
                )
                  return unavailable();
                const { snapshot } = dialog;
                if (
                  reply.aggregate.revision !== snapshot.revision ||
                  (reply.aggregate.offerRevision !== undefined &&
                    reply.aggregate.offerRevision !== snapshot.offerRevision) ||
                  reply.aggregate.definitionRevision !== snapshot.definitionRevision ||
                  !isDeepStrictEqual(reply.aggregate.key, snapshot.header.key)
                )
                  throw new StorageError('一括編集の版が変更されています。', 409);
                return { kind: 'delete', input: () => reply.aggregate! };
              }
              if (
                'values' in reply &&
                reply.action === 'aggregateAddition' &&
                reply.aggregateAddition
              ) {
                const input = reply.aggregateAddition;
                if (
                  input.revision !== dialog.snapshot.revision ||
                  !isDeepStrictEqual(input.key, dialog.snapshot.header.key)
                )
                  throw new StorageError('表示された一括編集画面を読み直してください。', 409);
                if (input.action === 'finish') return unavailable();
                if (
                  input.action === 'call' &&
                  !dialog.buttons?.some(
                    ({ id, action, enabled }) =>
                      id === String(input.button) && enabled && action.startsWith('CALL_TO_ADD'),
                  )
                )
                  return unavailable();
                if (
                  input.action === 'list' &&
                  !dialog.snapshot.rowAddition?.offerId &&
                  (input.button !== undefined ||
                    dialog.buttons?.some(({ action }) => action === 'ADD_SELECTED')) &&
                  !dialog.buttons?.some(
                    ({ id, action, enabled }) =>
                      enabled &&
                      action === 'ADD_SELECTED' &&
                      (input.button === undefined || id === String(input.button)),
                  )
                )
                  return unavailable();
                return { kind: 'addition', input };
              }
              if (
                'row' in reply &&
                reply.row &&
                reply.aggregate &&
                (reply.action === 'aggregateRow' ||
                  reply.action === 'aggregateRowPrepare' ||
                  reply.action === 'aggregateRowDiscard')
              ) {
                if (
                  reply.aggregate.revision !== dialog.snapshot.revision ||
                  !isDeepStrictEqual(reply.aggregate.key, dialog.snapshot.header.key) ||
                  reply.aggregate.definitionRevision !== dialog.snapshot.definitionRevision
                )
                  throw new StorageError('一括編集の版が変更されています。', 409);
                if (!dialog.operations?.add && !Object.hasOwn(dialog.previews, reply.row.rowId))
                  return unavailable();
                return {
                  kind: 'preview',
                  action: reply.action,
                  row: reply.row,
                  draft: reply.aggregate,
                };
              }
              if (
                'values' in reply &&
                (reply.action === 'prompt' || reply.action === 'batchPrompt') &&
                reply.aggregate &&
                reply.source
              ) {
                if (
                  reply.aggregate.revision !== dialog.snapshot.revision ||
                  !isDeepStrictEqual(reply.aggregate.key, dialog.snapshot.header.key)
                )
                  throw new StorageError('一括編集の版が変更されています。', 409);
                return {
                  kind: 'addition',
                  input: {
                    action: 'prompt',
                    source: reply.source,
                    row: reply.aggregatePromptRow,
                    key: reply.aggregate.key,
                    revision: reply.aggregate.revision,
                    draft: { header: reply.aggregate.header, rows: reply.aggregate.rows },
                  },
                };
              }
              if (
                'rowIndex' in reply &&
                'aggregate' in reply &&
                reply.action === 'aggregateRemove'
              ) {
                const commands = dialog.buttons?.filter(
                  ({ action, enabled }) => action === 'REMOVE_ROW' && enabled,
                );
                if (
                  !dialog.operations?.remove ||
                  (reply.source !== undefined && !commands?.some(({ id }) => id === reply.source))
                )
                  return unavailable();
                // XF310.java:2161–2203,2265–2267: native REMOVE_ROW asks for
                // approval. Without that offered action, this Web affordance
                // merely stages an undoable draft, never a native gesture.
                return commands?.length
                  ? { kind: 'remove', source: reply.source, input: () => reply }
                  : { kind: 'stage-removal', input: () => reply };
              }
              if (reply.action === 'check' && reply.aggregate && dialog.operations?.check) {
                const gridDraft = 'gridDraft' in reply ? reply.gridDraft : undefined;
                if (gridDraft && !dialog.gridRemovalDraft) return unavailable();
                return {
                  kind: 'check',
                  gridDraft,
                  input: () => ({
                    aggregate: reply.aggregate!,
                    ...('removeNewRows' in reply && { removeNewRows: reply.removeNewRows }),
                  }),
                };
              }
              if (reply.action === 'save' && reply.aggregate && dialog.operations?.save)
                return { kind: 'save', input: () => reply.aggregate! };
              return unavailable();
            },
            true,
          ),
        dialog: ({ stepId, dialog, admit, chooserNavigation }) =>
          this.#present(stepId, dialog, (reply) => {
            if (dialog.kind === 'input')
              for (const { key, chooser } of dialog.fields)
                if (chooser) chooserNavigation?.(key, chooser.currentFolder, chooser.filter);
            return admit(reply);
          }),
        record: ({ stepId, dialog, reference }) => {
          if (dialog.kind === 'selection' && dialog.referenceId) {
            if (!reference) return unavailable();
            this.#referenceQueries.set(stepId, {
              functionId: dialog.functionId,
              referenceId: dialog.referenceId,
              reference,
            });
          }
          return this.#present(stepId, dialog, (reply) => {
            if (reply.cancel) return { ...reply, menu: reply.source === 'MENU' };
            if (
              dialog.kind === 'option' &&
              !reply.action &&
              typeof reply.choice === 'number' &&
              reply.choice >= 0 &&
              reply.choice < dialog.options.length &&
              !Object.keys(reply.values).length
            )
              return reply;
            if (dialog.kind === 'selection' && dialog.referenceId) {
              if (
                !reference ||
                !reply.selection ||
                reply.action ||
                reply.source ||
                reply.query ||
                reply.selections ||
                reply.selectionDelta ||
                Object.keys(reply.values).length
              )
                return unavailable();
              reference.admit(reply.selection);
              return reply;
            }
            if (dialog.kind !== 'record') return unavailable();
            const action = reply.action ?? 'save';
            if (
              (action === 'call' || action === 'recordButton') &&
              !dialog.buttons.some(
                (button) =>
                  button.id === reply.source && button.enabled && button.action === 'call',
              )
            )
              return unavailable();
            if (
              ![
                'recordTab',
                'recordList',
                'recordZip',
                'prompt',
                'reference',
                'selectionPrompt',
                'call',
                'recordButton',
              ].includes(action) &&
              !dialog.actions.some((offered) => offered === action)
            )
              return unavailable();
            return reply;
          }).finally(() => {
            this.#referenceQueries.delete(stepId);
          });
        },
        header: ({ stepId, dialog, admit }) =>
          this.#present(stepId, headerPresentation(dialog), (reply) => {
            if (
              reply.cancel ||
              ((dialog.kind === 'input' || dialog.kind === 'headerRead') && !reply.action)
            )
              return admit(reply);
            if (dialog.kind === 'header' || dialog.kind === 'unloaded-after-catch') {
              if (isHeaderTreeAction(reply.action)) return admit(reply);
              if (
                reply.action === 'headerTab' &&
                dialog.kind === 'header' &&
                dialog.tabs.some((tab) => tab.id === reply.source && tab.enabled)
              )
                return admit(reply);
              if (reply.action === 'headerQuery' && reply.query && dialog.kind === 'header')
                return admit(reply);
              if (dialog.kind === 'header' && reply.action === 'headerRow' && reply.selection)
                return admit(reply);
              if (dialog.kind === 'header' && reply.action === 'headerPrompt' && reply.source)
                return admit(reply);
              if (
                dialog.kind === 'header' &&
                ((reply.action === 'headerRows' &&
                  reply.selections &&
                  dialog.buttons.some(
                    ({ action, enabled }) => action === 'RETURN_ROWS' && enabled,
                  )) ||
                  (reply.action === 'headerCheck' && reply.selection))
              )
                return admit(reply);
              if (
                reply.action === 'headerButton' &&
                dialog.buttons.some(
                  (button) =>
                    button.id === reply.source &&
                    button.enabled &&
                    (button.action === 'EXIT' ||
                      (dialog.kind === 'header' &&
                        (['ADD', 'HEADER'].includes(button.action) ||
                          /^CALL\(.+\)$/.test(button.action)))),
                )
              )
                return admit(reply);
              if (
                dialog.kind === 'header' &&
                ((reply.action === 'headerRow' && reply.selection) ||
                  (reply.action === 'headerLink' && reply.source && reply.selection) ||
                  (reply.action === 'headerPrompt' && reply.source !== undefined))
              )
                return admit(reply);
            }
            return unavailable(); // Unloaded also permits navigation to an offered tree node.
          }),
        batch: {
          presentMain: true,
          supports: (fn) =>
            batchButtons(options.document, fn, 'main').some(
              ({ action, enabled }) => action === 'NEXT' && enabled,
            ),
          present: ({ stepId, dialog }) =>
            this.#present(stepId, dialog, (reply) => {
              const button =
                reply.action === 'batchButton' &&
                dialog.buttons.find(({ id, enabled }) => id === reply.source && enabled);
              if (
                !reply.cancel &&
                ![
                  'batchCheck',
                  'batchEdit',
                  'batchCellPrompt',
                  'batchList',
                  'batchFieldPrompt',
                  'batchFieldList',
                ].includes(reply.action ?? '') &&
                (!button || !['UPDATE', 'PREV', 'EXIT'].includes(button.action))
              )
                return unavailable();
              // The defined EXIT button carries the editor's draft on the
              // legacy wire. This is a close, never an implicit draft update.
              if (button && button.action === 'EXIT')
                return { stepId, operationId: stepId, cancel: true, values: {} };
              return { ...reply, operationId: stepId };
            }),
        },
        retainInitialSelectionFault: true,
        selection: ({
          stepId,
          phase,
          functionId: id,
          metadata,
          page,
          loadedPage,
          query,
          filterDraft,
          selected: listSelection,
          batchMain,
          diagnostic,
          message,
          selectable,
          autoSelection,
          deliverQueryAuto,
          initialQueryPending,
          scopedReadRefusal,
        }) => {
          this.#initialReadFault =
            phase === 'read-failure' ? { stepId, scopedRefusal: scopedReadRefusal } : undefined;
          const fn = options.document.functions.find((fn) => fn.id === id)!;
          const buttons = fn.type === 'XF110' ? batchButtons(options.document, fn, 'main') : [];
          const batch =
            !!batchMain && buttons.some(({ action, enabled }) => action === 'NEXT' && enabled);
          const batchReady = batch && phase === 'main';
          const rowMode = fn.type === 'XF100' ? xf100SelectionMode(fn) : 'none';
          const list = (fn.type === 'XF100' ? listButtons(options.document, fn) : buttons).map(
            (button) =>
              (phase === 'read-failure' && button.action !== 'EXIT') ||
              (batch && !batchReady && button.action === 'NEXT')
                ? { ...button, enabled: false }
                : button,
          );
          const allowed = (action: string) =>
            list.some((item) => item.action === action && item.enabled);
          const offered = (row: unknown) => selectable.some((item) => isDeepStrictEqual(item, row));
          const autoWaiter = this.#next;
          const waiting = this.#present(
            stepId,
            batch && batchMain
              ? {
                  kind: 'batch',
                  stage: 'main',
                  functionId: id,
                  title: fn.name,
                  message: message ?? '',
                  metadata: diagnostic ? { ...metadata, diagnostic } : metadata,
                  page: autoSelection && query?.refresh === undefined ? undefined : page,
                  fields: [],
                  options: [],
                  parameters: {},
                  filters: {
                    ...metadata.filterDefaults,
                    ...JSON.parse(batchMain.query?.filters ?? '{}'),
                  },
                  query: batchMain.query,
                  selected: batchMain.selected,
                  rows: [],
                  editOffset: 0,
                  editable: [],
                  lists: [],
                  choices: page?.fieldChoices ?? metadata.fieldChoices ?? {},
                  buttons: list,
                  dependencies: [],
                }
              : {
                  kind: 'selection',
                  functionId: id,
                  title: fn.name,
                  message: diagnostic ?? message ?? '',
                  metadata,
                  page:
                    initialQueryPending ||
                    (autoSelection && !deliverQueryAuto && query?.refresh === undefined)
                      ? undefined
                      : page,
                  lastQuery: query,
                  continuationUsesSubmittedFilters: true,
                  filterDraft,
                  selected: listSelection,
                  rowMode,
                  multiple: rowMode === 'multiple',
                  allowNull: allowed('NULL'),
                  buttons: list,
                  fields: [],
                  options: [],
                  parameters: {},
                },
            (reply) => {
              const button =
                batch &&
                reply.action === 'batchButton' &&
                list.find(({ id, enabled }) => id === reply.source && enabled);
              const listButton =
                reply.action === 'selectionButton'
                  ? list.find(
                      (button): button is Exclude<(typeof list)[number], false> =>
                        !!button && button.id === reply.source && button.enabled,
                    )
                  : undefined;
              if (
                reply.cancel ||
                (button && button.action === 'EXIT') ||
                (listButton && listButton.action === 'EXIT')
              )
                return { action: 'close', menu: reply.source === 'MENU' } as const;
              // A failed first read can only close or deliver its existing search
              // diagnostic. Never consume the step as an unrelated row command.
              if (phase === 'read-failure' && !(reply.action === 'selectionQuery' && reply.query))
                return unavailable();
              if (
                (reply.action === 'returnNull' || (listButton && listButton.action === 'NULL')) &&
                allowed('NULL')
              )
                return { action: 'null' } as const;
              if (
                (reply.action === 'returnRows' ||
                  (listButton && listButton.action === 'RETURN_ROWS')) &&
                rowMode === 'multiple' &&
                allowed('RETURN_ROWS')
              ) {
                if (
                  !reply.selections?.length ||
                  reply.selections.length > 200 ||
                  !reply.selections.every(offered)
                )
                  throw new StorageError('候補を再検索して行を選び直してください。', 409);
                return { action: 'rows', rows: reply.selections } as const;
              }
              if (
                !batch &&
                reply.action === 'selectionButton' &&
                reply.source &&
                (listButton?.action === 'ADD' || listButton?.action.startsWith('CALL('))
              ) {
                if (reply.selections !== undefined) {
                  const keys = new Set<string>();
                  if (
                    reply.selections.length > 200 ||
                    !reply.selections.every((selection) => {
                      if (!offered(selection)) return false;
                      const key = JSON.stringify(
                        Object.entries(selection.key).sort(([a], [b]) => a.localeCompare(b)),
                      );
                      if (keys.has(key)) return false;
                      keys.add(key);
                      return true;
                    })
                  )
                    throw new StorageError('候補を再検索して行を選び直してください。', 409);
                }
                return {
                  action: 'button',
                  source: reply.source,
                  ...(reply.selections && { selections: reply.selections }),
                  values: reply.values,
                } as const;
              }
              if (!batch && reply.action === 'selectionLink' && reply.source && reply.selection) {
                const column = fn.columns.find(({ source }) => source === reply.source);
                if (!column || !listLinkedCall(column.options))
                  throw new StorageError('この列ではリンクを利用できません。', 422);
                if (!offered(reply.selection))
                  throw new StorageError('候補を再検索して行を選び直してください。', 409);
                if (reply.selections !== undefined) {
                  const keys = new Set<string>();
                  if (
                    reply.selections.length > 200 ||
                    !reply.selections.every((selection) => {
                      if (!offered(selection)) return false;
                      const key = JSON.stringify(
                        Object.entries(selection.key).sort(([a], [b]) => a.localeCompare(b)),
                      );
                      if (keys.has(key)) return false;
                      keys.add(key);
                      return true;
                    })
                  )
                    throw new StorageError('候補を再検索して行を選び直してください。', 409);
                }
                return {
                  action: 'link',
                  source: reply.source,
                  selection: reply.selection,
                  ...(reply.selections !== undefined && { selections: reply.selections }),
                  values: reply.values,
                } as const;
              }
              if (
                batchReady &&
                reply.action === 'batchSelect' &&
                !reply.selectionDelta &&
                reply.selections
              ) {
                if (!reply.selections.every(offered))
                  throw new StorageError('候補を再検索して行を選び直してください。', 409);
                return { action: 'batchSelection', rows: reply.selections } as const;
              }
              if (batchReady && reply.action === 'batchSelect' && reply.selectionDelta) {
                if (
                  !reply.selectionDelta.rows.length ||
                  !reply.selectionDelta.rows.every((item) =>
                    selectable.some((row) => isDeepStrictEqual(row, item)),
                  )
                )
                  return unavailable();
                return { action: 'batchSelect', delta: reply.selectionDelta } as const;
              }
              const selected = reply.selections ?? batchMain?.selected;
              if (batchReady && button && button.action === 'NEXT' && selected?.length) {
                if (
                  !selected.every((selection) =>
                    [...selectable, ...(batchMain?.selected ?? [])].some((row) =>
                      isDeepStrictEqual(row, selection),
                    ),
                  )
                )
                  throw new StorageError('候補を再検索して行を選び直してください。', 409);
                return { action: 'batch', rows: selected } as const;
              }
              if (fn.type === 'XF100' && reply.action === 'selectionPrompt') {
                const field = fn.filters.find((item) => item.source === reply.source);
                const call = field && promptCall(field.options);
                if (
                  !field ||
                  !call ||
                  optionTokens(field.options).some((item) =>
                    ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(item),
                  )
                )
                  throw new StorageError('この一覧の検索条件から候補を呼び出せません。', 422);
                try {
                  recordPromptFunction(options.document, call);
                  for (const pair of call.put)
                    if (!fn.filters.some((filter) => filter.source === pair.from))
                      throw new Error('送信する検索項目がありません: ' + pair.from);
                } catch (error) {
                  throw new StorageError(
                    error instanceof Error ? error.message : String(error),
                    422,
                  );
                }
                for (const [index, value] of Object.entries(reply.values)) {
                  const filter = fn.filters[Number(index)];
                  if (
                    !/^\d+$/.test(index) ||
                    !filter ||
                    (value !== null && typeof value !== 'string')
                  )
                    throw new StorageError('検索条件への引数が不正です。', 422);
                  if (
                    optionTokens(filter.options).some((item) =>
                      ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(item),
                    )
                  ) {
                    const fixed =
                      metadata.filterDefaults?.[index] ?? filterInitialValue(filter.options);
                    if (value !== (fixed ?? ''))
                      throw new StorageError('変更できない検索条件です: ' + filter.source, 422);
                  }
                }
                return { action: 'prompt', source: reply.source!, values: reply.values } as const;
              }
              if (
                (reply.action === 'selectionQuery' || (batch && reply.action === 'batchQuery')) &&
                reply.query
              )
                return {
                  action: 'search',
                  operationId: stepId,
                  query: reply.query,
                  deferAuto: this.#queryDispatch,
                  ...(rowMode === 'multiple' &&
                    reply.selections?.length &&
                    reply.selections.length <= 200 &&
                    reply.selections.every(offered) && { selections: reply.selections }),
                } as const;
              if (batchReady && reply.action === 'batchPrompt' && reply.source) {
                const field = fn.filters.find(({ source }) => source === reply.source);
                if (!field || !promptCall(field.options)) return unavailable();
                return {
                  action: 'batchPrompt',
                  source: reply.source,
                  values: reply.values,
                } as const;
              }
              if (
                !batch &&
                (rowMode === 'single' || rowMode === 'detail') &&
                !reply.action &&
                reply.selection &&
                selectable.some((row) => isDeepStrictEqual(row, reply.selection))
              )
                return { action: 'select', ...reply.selection } as const;
              return unavailable();
            },
            false,
            Boolean(autoSelection && !deliverQueryAuto),
          );
          if (loadedPage) this.#loadedList = { stepId, page: loadedPage };
          if (autoSelection) {
            const result = Promise.resolve().then(() =>
              this.reply({ stepId, selection: autoSelection, cancel: false, values: {} }),
            );
            // Cancellation or revoked authorization can race delivery. The HTTP
            // waiter observes the failure, but must not leave an unhandled job.
            void result.then(
              (state) => autoWaiter.resolve(state),
              (error: unknown) => {
                this.#fail(error);
                autoWaiter.resolve(this.snapshot());
              },
            );
            this.#autoSelection = { stepId, result };
          }
          return waiting;
        },
      },
      functionId,
      input,
    );
  }

  completion() {
    return this.#run.whenFinished();
  }

  start() {
    const initial = this.#next.promise;
    void this.#run.start().then(
      (outcome) => {
        this.#settle(outcome);
        if (outcome.kind === 'merge-conflict' && !this.#replies.size)
          this.#originalConflict = this.snapshot();
      },
      (error: unknown) => this.#fail(error),
    );
    return initial;
  }

  #set(state: Partial<ExecutionState>, notify = true) {
    this.state = { ...this.state, ...state, sequence: this.state.sequence! + 1 };
    if (this.#loadedList && this.state.pending?.stepId !== this.#loadedList.stepId)
      this.#loadedList = undefined;
    if (notify) this.#next.resolve(this.snapshot());
  }

  #present<T>(
    stepId: string,
    dialog: Pending['dialog'],
    validate: (reply: ExecutionReply) => T,
    aggregate?: false,
    deferNotify?: boolean,
  ): Promise<T>;
  #present<T>(
    stepId: string,
    dialog: Pending['dialog'],
    validate: (reply: WorkspaceReply) => T,
    aggregate: true,
    deferNotify?: boolean,
  ): Promise<T>;
  #present<T>(
    stepId: string,
    dialog: Pending['dialog'],
    validate: (reply: never) => T,
    aggregate = false,
    deferNotify = false,
  ) {
    const pending = response<T>();
    this.#reply = {
      reject: (error) => {
        if (error === retireBorrowedWait) {
          try {
            this.#run.abandonPresentation(stepId);
          } catch (cleanupError) {
            pending.reject(cleanupError);
            return;
          }
        }
        pending.reject(error);
      },
      send: (input) => {
        try {
          if (!aggregate && (!('cancel' in input) || !('values' in input))) return unavailable();
          validateWorkspaceControlEdits(dialog, input, this.#document);
          pending.resolve(validate(input as never));
        } catch (error) {
          if (error instanceof StorageError && !isTerminalHostError(error)) throw error;
          if (!isTerminalHostError(error))
            throw new StorageError(
              error instanceof Error ? error.message : '入力を確認してください。',
              422,
            );
          pending.reject(error);
        }
      },
    };
    const { console, suspendedTimers } = this.#run.consolePresentation();
    this.#set(
      {
        status: 'waiting',
        pending: { stepId, dialog },
        console,
        suspendedTimers: suspendedTimers.length ? suspendedTimers : undefined,
        logs: this.#run.processLogs(true),
        errorDiagnostics: this.#run.errorDiagnostics(),
      },
      !deferNotify,
    );
    return pending.promise;
  }

  #settle(outcome: BorrowedXf000Outcome) {
    const metadata = {
      commits: outcome.receipts.length,
      logs: this.#run.processLogs(true),
      errorDiagnostics: [...outcome.diagnostics],
    };
    if (outcome.kind === 'removal-approval' && !this.#cancelled) {
      this.#set({
        ...metadata,
        status: 'waiting',
        pending: outcome.pending,
        error: undefined,
        checkpointConflict: undefined,
      });
      return;
    }
    if (outcome.kind === 'merge-conflict' && !this.#cancelled) {
      this.#conflict = outcome.conflict;
      // Do not serialize the port's internal dependency reason, identity or epoch.
      const message = 'Not committed; pending work retained.';
      this.#set({
        ...metadata,
        status: 'waiting',
        pending: undefined,
        error: message,
        checkpointConflict: { checkpointId: outcome.conflict.checkpoint.checkpointId, message },
      });
      return;
    }
    if (outcome.kind === 'console' && outcome.console.visible) {
      const offer = (this.#console = outcome.console);
      const { console, suspendedTimers } = this.#run.consolePresentation();
      this.#set({
        ...metadata,
        status: 'waiting',
        error: undefined,
        suspendedTimers: suspendedTimers.length ? suspendedTimers : undefined,
        console,
        pending: {
          stepId: offer.stepId,
          dialog: {
            kind: 'timerConsole',
            title: offer.title,
            executed: offer.executed,
            message: '',
            options: [],
            fields: [],
          },
        },
      });
      return;
    }
    if (outcome.kind === 'returned') {
      const outputs = this.#run.reportOutputMetadata();
      this.#terminal({
        ...metadata,
        status: 'completed',
        ...publicExecutionResult(outcome.result.returnMap),
        ...(outcome.result.aggregateSaved && {
          aggregateSaved: true as const,
          aggregateKey: outcome.result.aggregateKey,
        }),
        outputs,
      });
      this.#modalResult = this.snapshot();
      this.#scheduleHidden();
    } else
      this.#fail(
        outcome.kind === 'failed' ? outcome.error : new Error('Unsupported workspace outcome.'),
        metadata,
      );
  }

  #clearWake() {
    clearTimeout(this.#wake);
    this.#wake = undefined;
  }

  #scheduleHidden() {
    this.#clearWake();
    const clock = this.#clock;
    if (
      !clock ||
      !this.claimTimer ||
      this.#retiringTimers ||
      this.#releaseTimer ||
      !this.#modalResult
    )
      return;
    let offer: BorrowedConsoleOffer | undefined;
    try {
      offer = this.#run
        .consoleOffers()
        .filter(
          ({ visible, schedule }) => !visible && schedule?.armed && schedule.target !== undefined,
        )
        .sort((left, right) => left.schedule!.target! - right.schedule!.target!)[0];
    } catch (error) {
      this.#failTimer(error);
      return;
    }
    if (!offer) {
      this.timerFinished?.();
      return;
    }
    const { generation, target } = offer.schedule!;
    // Poll the host clock with an unref'ed wake, not a browser lease. A busy
    // Session does not consume the offer or create a second workspace.
    this.#wake = setTimeout(
      () => {
        this.#wake = undefined;
        if (this.#retiringTimers) return;
        try {
          if (clock.now() < target!) {
            this.#scheduleHidden();
            return;
          }
          this.#authorize('timer', offer.functionId);
          const release = this.claimTimer?.();
          if (!release) {
            this.#scheduleHidden();
            return;
          }
          this.#releaseTimer = release;
          let delivery;
          try {
            delivery = this.#run.replyConsole(offer, { kind: 'due', generation, target: target! });
          } catch (error) {
            this.#finishTimerTurn();
            if (error instanceof StorageError && error.status === 409) {
              this.#scheduleHidden();
              return;
            }
            throw error;
          }
          this.#timerWork = delivery.then(
            (result) => this.#settleHidden(result),
            (error: unknown) => this.#failTimer(error),
          );
        } catch (error) {
          this.#failTimer(error);
        }
      },
      Math.max(100, Math.min(target! - clock.now(), 1000)),
    ).unref();
  }

  #finishTimerTurn() {
    this.#releaseTimer?.();
    this.#releaseTimer = undefined;
  }

  #failTimer(error: unknown) {
    this.#conflict = undefined;
    this.#set({
      status: this.#modalResult!.status,
      checkpointConflict: undefined,
      error: error instanceof Error ? error.message : String(error),
    });
    // Do not await retirement from its own delivery callback. Keep the turn
    // until the VM has been reclaimed, including on the failed tick path.
    void this.retireTimers().catch((cause: unknown) => {
      this.#deliveryFailure ??= terminalHostError(cause);
    });
  }

  #settleHidden(outcome: BorrowedXf000Outcome) {
    if (
      !this.#retiringTimers &&
      (outcome.kind === 'merge-conflict' ||
        outcome.kind === 'removal-approval' ||
        (outcome.kind === 'console' && outcome.console.visible))
    ) {
      // The tick still owns the Session turn. Deliver a child wait through
      // the same route as a foreground wait, but keep the completed root Map.
      this.#settle(outcome);
      return;
    }
    const root = this.#modalResult!;
    this.#conflict = undefined;
    this.#reply = undefined;
    this.#console = undefined;
    this.#hostChoices.clear();
    if (!this.#retiringTimers) this.#finishTimerTurn();
    this.#set(
      {
        status: root.status,
        result: root.result,
        console: root.console,
        suspendedTimers: root.suspendedTimers,
        pending: undefined,
        checkpointConflict: undefined,
        commits: outcome.receipts.length,
        logs: this.#run.processLogs(true),
        errorDiagnostics: [...outcome.diagnostics],
        error: outcome.kind === 'failed' ? outcome.error.message : root.error,
      },
      false,
    );
    this.#next.resolve(this.snapshot());
    if (!this.#retiringTimers && outcome.kind !== 'failed') this.#scheduleHidden();
    else if (!this.#retiringTimers) this.timerFinished?.();
  }

  #fail(error: unknown, metadata: Partial<ExecutionState> = {}) {
    // Failure to dispose an already retired execution is reported separately.
    const retirementFailure = this.#run.incompleteRetirementFailure;
    this.#terminal({
      ...metadata,
      status: this.#cancelled && !retirementFailure ? 'cancelled' : 'failed',
      error:
        retirementFailure?.message ??
        this.#cancelled ??
        (error instanceof Error ? error.message : String(error)),
    });
  }

  #terminal(state: Partial<ExecutionState>) {
    this.#hostChoices.clear();
    this.#reply = undefined;
    this.#console = undefined;
    const { closedConsole, closedConsoleError } = this.#run.consolePresentation();
    this.#set(
      {
        ...state,
        error: state.error ?? closedConsoleError,
        console: closedConsole,
        suspendedTimers: undefined,
        pending: undefined,
        checkpointConflict: undefined,
      },
      false,
    );
    try {
      this.finished(this.state);
    } catch (error) {
      this.#deliveryFailure ??= terminalHostError(error);
      this.#set(
        {
          status: 'failed',
          result: undefined,
          outputs: undefined,
          error: this.#deliveryFailure.message,
        },
        false,
      );
    } finally {
      this.#next.resolve(this.snapshot());
    }
  }

  directAggregateAction(
    attemptId: string,
    input: DirectAggregateCommand,
    retry?: { checkpointId: string; retryId: string },
    recoverOnly = false,
  ): Promise<ExecutionState> {
    this.assertPresentation();
    let prior = this.#directAggregateAttempts.get(attemptId);
    if (prior && !isDeepStrictEqual(prior.input, input))
      throw new StorageError('同じ操作IDで異なる一括編集の入力は送信できません。', 409);
    if (retry) {
      if (!prior) throw new StorageError('この一括編集の確定要求は終了しています。', 409);
      return this.#retryDirectAggregate(prior, retry);
    }
    if (prior) return prior.result.then((state) => structuredClone(state));
    const pending = this.state.pending;
    if (
      recoverOnly ||
      pending?.stepId !== input.stepId ||
      (pending.dialog.kind !== 'aggregate' && pending.dialog.kind !== 'aggregateRemovalApproval') ||
      (pending.dialog.kind === 'aggregateRemovalApproval') !== (input.action === 'approval') ||
      this.#frames.length !== 1 ||
      pending.dialog.functionId !== this.state.functionId ||
      this.#directAggregateAttempts.size >= 128 ||
      this.#replies.has(input.stepId)
    )
      throw new StorageError('表示された一括編集画面は終了しています。', 409);
    const result = this.reply(this.#directAggregateReply(pending, input));
    prior = { input: structuredClone(input), result, latest: result, retries: new Map() };
    this.#directAggregateAttempts.set(attemptId, prior);
    return result.then((state) => structuredClone(state));
  }

  #directAggregateReply(pending: Pending, input: DirectAggregateCommand): WorkspaceReply {
    const { stepId } = input;
    if (input.action === 'approval')
      return {
        stepId,
        approvalId: input.approvalId,
        revision: input.revision,
        approve: input.approve,
      };
    if (pending.dialog.kind !== 'aggregate') return unavailable();
    const base = { stepId, values: {}, cancel: false };
    const { dialog } = pending;
    const { snapshot } = dialog;
    switch (input.action) {
      case 'check':
      case 'save':
      case 'delete':
        // Validate the offered view before waking the rule owner. The engine
        // independently revalidates the complete write set under its lease.
        if (
          input.draft.definitionRevision !== snapshot.definitionRevision ||
          input.draft.revision !== snapshot.revision ||
          (input.draft.offerRevision !== undefined &&
            input.draft.offerRevision !== snapshot.offerRevision) ||
          !isDeepStrictEqual(input.draft.key, snapshot.header.key)
        )
          throw new StorageError('一括編集の版が変更されています。', 409);
        return { ...base, action: input.action, aggregate: input.draft };
      case 'close':
        return { ...base, cancel: true };
      case 'reload':
        if (
          !isDeepStrictEqual(input.key, this.state.aggregateKey ?? snapshot.header.key) &&
          !isDeepStrictEqual(input.key, snapshot.header.key)
        )
          throw new StorageError('表示された一括編集画面を読み直してください。', 409);
        return { ...base, action: 'aggregateReload' };
      case 'add': {
        const operation = input.input;
        if (
          operation.action === 'prompt' &&
          operation.frameId !== undefined &&
          operation.frameId !== this.state.id
        )
          throw new StorageError('表示された一括編集画面が見つかりません。', 404);
        // CALL_TO_ADD and PROMPT run inline. There is no detached child to
        // finish or transfer and a legacy finish packet must not consume a step.
        return { ...base, action: 'aggregateAddition', aggregateAddition: operation };
      }
      case 'row': {
        if (
          !isDeepStrictEqual(input.key, snapshot.header.key) ||
          input.revision !== snapshot.revision ||
          input.row.offerRevision !== snapshot.offerRevision
        )
          throw new StorageError('明細の版が変更されています。', 409);
        return {
          ...base,
          action: 'aggregateRow',
          row: input.row,
          aggregate: {
            key: snapshot.header.key,
            revision: snapshot.revision,
            definitionRevision: snapshot.definitionRevision,
            offerRevision: snapshot.offerRevision,
            rows:
              input.rows ??
              dialog.input?.rows ??
              snapshot.rows.map(({ key, revision }) => ({
                key,
                revision,
                operation: 'update',
                values: {},
              })),
            header: input.row.header ?? dialog.input?.header ?? {},
          },
        };
      }
    }
  }

  async #retryDirectAggregate(
    prior: {
      latest: Promise<ExecutionState>;
      retries: Map<string, { checkpointId: string; result: Promise<ExecutionState> }>;
    },
    retry: { checkpointId: string; retryId: string },
  ) {
    // Await only decision of the recorded step, not a new rule turn. Check
    // replay again after the wait in case another request just admitted retry.
    const latest = prior.latest;
    const state = await latest;
    this.assertPresentation();
    const replay = prior.retries.get(retry.retryId);
    if (replay?.checkpointId === retry.checkpointId) return structuredClone(await replay.result);
    if (
      replay ||
      prior.latest !== latest ||
      this.#retryAttempts.has(retry.retryId) ||
      state.checkpointConflict?.checkpointId !== retry.checkpointId
    )
      throw new StorageError('この一括編集の確定要求は終了しています。', 409);
    const result = this.retryCheckpoint(retry.checkpointId, retry.retryId);
    prior.retries.set(retry.retryId, { checkpointId: retry.checkpointId, result });
    prior.latest = result;
    return structuredClone(await result);
  }

  reply(input: WorkspaceReply) {
    this.assertPresentation();
    const replay = this.#replies.get(input.stepId);
    if (replay) {
      if (!isDeepStrictEqual(replay.input, input))
        throw new StorageError('同じ入力IDで異なる内容は送信できません。', 409);
      return replay.result;
    }
    if ('approve' in input) {
      if (
        this.state.pending?.stepId !== input.stepId ||
        this.state.pending.dialog.kind !== 'aggregateRemovalApproval'
      )
        throw new StorageError('明細削除の確認は終了しています。', 409);
      if (this.#replies.size >= 10_000) throw new StorageError('入力回数が上限を超えました。', 422);
      const delivery = this.#run.replyRemovalApproval(input);
      const next = (this.#next = response<ExecutionState>());
      this.#set({ status: 'running', pending: undefined }, false);
      this.#replies.set(input.stepId, { input: structuredClone(input), result: next.promise });
      this.#followDelivery(delivery);
      return next.promise;
    }
    if ('cancel' in input && this.#console?.stepId === input.stepId) {
      if (this.#replies.size >= 10_000) throw new StorageError('入力回数が上限を超えました。', 422);
      const { values, choice } = input;
      const { time, repeat, runNow, runOnOffDays } = values as {
        time?: string;
        repeat?: boolean;
        runNow?: boolean;
        runOnOffDays?: boolean;
      };
      const action = input.cancel
        ? ({ kind: 'window' } as const)
        : choice === 0
          ? ({ kind: 'start', time, repeat, runNow, runOnOffDays } as const)
          : choice === 1
            ? ({ kind: 'exit' } as const)
            : choice === 2 &&
                typeof values.target === 'number' &&
                typeof values.generation === 'number'
              ? ({ kind: 'due', generation: values.generation, target: values.target } as const)
              : choice === 3
                ? ({ kind: 'stop' } as const)
                : choice === 4
                  ? ({ kind: 'menu' } as const)
                  : unavailable();
      return this.#consoleReply(this.#console, action, input);
    }
    if (!this.#reply || this.state.pending?.stepId !== input.stepId)
      throw new StorageError('この入力要求は終了しています。', 409);
    if (this.#replies.size >= 10_000) throw new StorageError('入力回数が上限を超えました。', 422);
    if ('cancel' in input && !input.cancel)
      for (const [key, choice] of this.#hostChoices)
        if (choice.step === input.stepId && input.values[key] === choice.path) choice.validate();
    this.#reply.send(input); // Throws before any reply is consumed if the operation isn't admitted.
    this.#hostChoices.clear();
    this.#reply = undefined;
    this.#next = response<ExecutionState>();
    this.#set({ status: 'running', pending: undefined }, false);
    this.#replies.set(input.stepId, { input: structuredClone(input), result: this.#next.promise });
    return this.#next.promise;
  }

  queryFunction(stepId: string) {
    this.assertPresentation();
    const prior = this.#queries.get(stepId);
    const pending = this.state.pending;
    if (prior) return prior.functionId;
    if (pending?.stepId === stepId && pending.dialog.kind === 'selection')
      return pending.dialog.functionId;
    throw new StorageError('この検索要求は終了しています。', 409);
  }

  queryPage(stepId: string, query: QueryPageInput) {
    const functionId = this.queryFunction(stepId);
    this.#authorize('replay', functionId);
    const reference = this.#referenceQueries.get(stepId);
    if (reference) {
      const pending = this.state.pending;
      if (
        pending?.stepId !== stepId ||
        pending.dialog.kind !== 'selection' ||
        pending.dialog.functionId !== reference.functionId ||
        pending.dialog.referenceId !== reference.referenceId
      )
        throw new StorageError('この検索要求は終了しています。', 409);
      const page = reference.reference.page(query);
      if (this.state.pending?.stepId !== stepId)
        throw new StorageError('この検索要求は終了しています。', 409);
      this.#authorize('replay', functionId);
      return page;
    }
    const prior = this.#queries.get(stepId);
    if (prior) {
      if (!isDeepStrictEqual(prior.query, query))
        throw new StorageError('同じ入力IDで異なる検索条件は送信できません。', 409);
      return prior.result;
    }
    if (this.#queries.size >= 128) throw new StorageError('検索回数が上限を超えました。', 422);
    let delivery;
    const initialReadFault =
      this.#initialReadFault?.stepId === stepId ? this.#initialReadFault : undefined;
    this.#queryDispatch = true;
    try {
      delivery = this.reply({ stepId, action: 'selectionQuery', query, cancel: false, values: {} });
    } finally {
      this.#queryDispatch = false;
    }
    const result = delivery.then(async (state): Promise<WorkspaceQueryResult> => {
      const page = state.pending?.dialog.kind === 'selection' && state.pending.dialog.page;
      const current = await this.#afterAutoSelection(state);
      this.#authorize('replay', functionId);
      if (current.checkpointConflict)
        return { kind: 'checkpoint-conflict', ...current.checkpointConflict };
      if (
        initialReadFault ||
        current.status === 'failed' ||
        (!page && current.pending?.dialog.kind === 'selection')
      )
        throw new StorageError(
          initialReadFault?.scopedRefusal ?? '一覧を読み取れませんでした。',
          422,
        );
      return page || { kind: 'closed' };
    });
    this.#queries.set(stepId, { functionId, query: structuredClone(query), result });
    return result;
  }

  #afterAutoSelection(state: ExecutionState) {
    const auto = this.#autoSelection;
    return auto && auto.stepId === state.pending?.stepId ? auto.result : state;
  }

  #consoleReply(
    offer: BorrowedConsoleOffer,
    action: Parameters<BorrowedXf000Execution['replyConsole']>[1],
    input?: ExecutionReply,
  ) {
    const delivery = this.#run.replyConsole(offer, action);
    this.#console = undefined;
    const next = (this.#next = response<ExecutionState>());
    this.#set({ status: 'running', pending: undefined }, false);
    if (input)
      this.#replies.set(input.stepId, { input: structuredClone(input), result: next.promise });
    this.#followDelivery(delivery);
    return next.promise;
  }

  #followDelivery(delivery: Promise<BorrowedXf000Outcome>) {
    const hidden = this.#releaseTimer !== undefined;
    const work = delivery.then(
      (outcome) => (hidden ? this.#settleHidden(outcome) : this.#settle(outcome)),
      (error: unknown) => (hidden ? this.#failTimer(error) : this.#fail(error)),
    );
    if (hidden) this.#timerWork = work;
  }

  renewTimer(generation: number) {
    this.assertPresentation();
    if (!this.#console?.schedule?.armed || generation !== this.#console.schedule.generation)
      throw new StorageError('タイマーの世代または待機状態が変更されています。', 409);
    return this.snapshot();
  }

  stopTimer(generation: number) {
    this.assertPresentation();
    if (this.#console?.schedule?.armed && this.#console.schedule.generation === generation)
      return this.#consoleReply(this.#console, { kind: 'stop' });
    // A tick can have reached a child wait before the browser receives its
    // reply. Fence that exact ancestor without resuming either continuation.
    this.#run.stopSuspendedConsole(generation);
    const { console, suspendedTimers } = this.#run.consolePresentation();
    this.#set(
      { console, suspendedTimers: suspendedTimers.length ? suspendedTimers : undefined },
      false,
    );
    return this.nextState();
  }

  retryCheckpoint(checkpointId: string, retryId: string) {
    this.assertPresentation();
    const prior = this.#retryAttempts.get(retryId);
    if (prior) {
      if (prior.checkpointId !== checkpointId)
        throw new StorageError('同じ再試行IDは使用できません。', 409);
      return prior.result;
    }
    const conflict = this.#conflict;
    if (
      !conflict ||
      conflict.checkpoint.checkpointId !== checkpointId ||
      this.#retryAttempts.size >= 128
    )
      throw new StorageError('この確定要求は終了しています。', 409);
    // Admission/authorization may refuse synchronously. Do not consume any local
    // state or record a retry until the graph actually accepts it.
    const delivery = this.#run.retryCheckpoint(retryId, conflict);
    this.#conflict = undefined;
    const next = (this.#next = response<ExecutionState>());
    this.#set({ status: 'running', error: undefined, checkpointConflict: undefined }, false);
    const result = next.promise.then((state) => this.#afterAutoSelection(state));
    this.#retryAttempts.set(retryId, { checkpointId, result });
    this.#followDelivery(delivery);
    return result;
  }

  replayStart() {
    this.assertPresentation();
    if (this.#historyExpired) throw new StorageError('処理の有効時間が終了しました。', 404);
    return this.#originalConflict
      ? Promise.resolve(structuredClone(this.#originalConflict))
      : this.nextState();
  }

  async cancel(message = '処理を中止しました。') {
    // A cooperative turn still owns its borrow. Latch the request before
    // waiting so it cannot resume guest work or publish another offer.
    if (this.state.status === 'running' || this.state.status === 'waiting')
      this.#cancelRequest ??= message;
    while (this.state.status === 'running') await this.nextState();
    if (this.#modalResult) {
      await this.retireTimers(true);
      return this.snapshot();
    }
    if (this.state.status !== 'waiting') return this.snapshot();
    this.#cancelled = this.#cancelRequest;
    const conflict = this.#conflict;
    if (conflict) this.#retiredOnConflict = true;
    const approval = this.state.pending?.dialog.kind === 'aggregateRemovalApproval';
    this.#conflict = undefined;
    this.#next = response<ExecutionState>();
    this.#set({ status: 'running', pending: undefined }, false);
    if (conflict || this.#console) {
      // The old graph delivery has resolved. Retire under the host's owner
      // token and await the final outcome, not a guest close or another reply.
      void this.#run.whenFinished().then((outcome) => this.#settle(outcome));
      try {
        await this.retireTimers();
      } catch (error) {
        // A failed checkpoint retirement still rejects the parked VM and
        // publishes the final outcome above. Do not replace it with an HTTP error.
        if (!conflict || error !== this.#run.disposalFailure) throw error;
      }
    } else if (approval) {
      void this.#run.whenFinished().then((outcome) => this.#settle(outcome));
      this.#run.retireRemovalApproval();
    } else this.#reply?.reject(retireBorrowedWait);
    return this.#next.promise;
  }

  retireTimers(acknowledgeDisposal = false) {
    if (this.#timerRetirement) return this.#timerRetirement;
    this.#retiringTimers = true;
    const retiring = (async () => {
      try {
        if (this.#modalResult && this.#releaseTimer) {
          // A detached tick can be parked in an ordinary child or dialog,
          // not just at a timer/checkpoint wait. Abandon that exact step
          // before awaiting the suspended task's disposal.
          const reply = this.#reply;
          this.#reply = undefined;
          reply?.reject(retireBorrowedWait);
          this.#run.retireRemovalApproval();
        }
        await this.#run.retireConsoles();
        await this.#timerWork;
      } finally {
        this.#finishTimerTurn();
        this.#timerRetirement = undefined;
      }
      this.#conflict = undefined;
      if (this.#modalResult && this.state.checkpointConflict)
        this.#set({ ...this.#modalResult, commits: this.state.commits }, false);
      this.timerFinished?.(acknowledgeDisposal);
    })();
    this.#timerRetirement = retiring;
    this.#clearWake();
    return retiring;
  }

  assertPresentation() {
    this.#authorize('replay', this.#frames.at(-1)?.functionId ?? this.state.functionId);
  }

  nextState() {
    return this.state.status === 'running' ? this.#next.promise : Promise.resolve(this.snapshot());
  }
  snapshot() {
    return structuredClone({ ...this.state, ...this.activity?.presentation() });
  }
  authorizationFrames() {
    return [...this.#frames];
  }
}
