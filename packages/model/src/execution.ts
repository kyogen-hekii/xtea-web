import { z } from 'zod';
import {
  executeQuerySchema,
  aggregateWriteSchema,
  type AppAggregate,
  type AggregateWrite,
  recordValuesSchema,
  type RecordValues,
  type AppRecord,
  type AppPage,
  type ExecuteQuery,
} from './application';
import type { FieldChoiceMap } from './field-options';
import type { XF100SelectionMode } from './prompt';
import { aggregateAdditionSchema } from './detail-row-add-schema';
import { scriptValueSchema } from './script-json';

export const scriptParametersSchema = z.record(z.string().max(128), scriptValueSchema);

const ownedAggregateApprovalFields = {
  stepId: z.uuid(),
  approvalId: z.uuid(),
  revision: z.string().regex(/^[0-9a-f]{64}$/),
};
export const ownedAggregateApprovalReplySchema = z.strictObject({
  ...ownedAggregateApprovalFields,
  approve: z.boolean(),
});
export type OwnedAggregateApprovalReply = z.infer<typeof ownedAggregateApprovalReplySchema>;
const ownedAggregateApprovalSchema = z.strictObject({
  ...ownedAggregateApprovalFields,
  kind: z.literal('removal-approval'),
  rowNumber: z.number().int().positive(),
});
export type OwnedAggregateApproval = z.infer<typeof ownedAggregateApprovalSchema>;

/** Private standalone CHECK/SAVE wire results; not the public legacy shapes. */
export const ownedAggregateWriteResponseSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('checked') }),
  ownedAggregateApprovalSchema,
  z.strictObject({
    kind: z.literal('removal-reviewed'),
    input: aggregateWriteSchema,
    message: z.string(),
  }),
  z.strictObject({ kind: z.literal('updated'), key: recordValuesSchema }),
  z.strictObject({
    kind: z.literal('closed'),
    result: scriptParametersSchema,
    diagnostics: z.array(z.string()),
  }),
  z.strictObject({ kind: z.literal('checkpoint-conflict'), message: z.string() }),
]);
// Validate JSON at the boundary; avoid recursively expanding JSON types in the Hono client.
export type ScriptParameters = Record<string, unknown>;
export type OwnedAggregateWriteResponse =
  | OwnedAggregateApproval
  | { kind: 'removal-reviewed'; input: AggregateWrite; message: string }
  | { kind: 'checked' }
  | { kind: 'updated'; key: RecordValues }
  | { kind: 'closed'; result: ScriptParameters; diagnostics: string[] }
  | { kind: 'checkpoint-conflict'; message: string };
export const startExecutionSchema = z
  .object({
    requestId: z.uuid(),
    definitionRevision: z.number().int().positive(),
    parameters: scriptParametersSchema.default({}),
  })
  .strict();
// XF000 starts its return Map with a shallow copy of parameters. These keys
// must be authored by the function, not accepted as inputs on either HTTP lane.
export const isXf000ReturnKey = (key: string) =>
  key === 'RESULT' || key === 'RETURN_CODE' || key === 'RETURN_TO' || key === 'RETURN_MESSAGE';

/** Authenticated non-interactive XF000 request. Execution mode is host-selected. */
export const externalScriptRequestSchema = z
  .object({
    FUNCTION: z.string().min(1).max(128),
    requestId: z.uuid(),
    definitionRevision: z.number().int().positive(),
    parameters: scriptParametersSchema.default({}),
  })
  .strict()
  .refine(({ parameters }) => !Object.keys(parameters).some(isXf000ReturnKey), {
    path: ['parameters'],
    message: '外部実行の引数に戻り値専用キーは指定できません。',
  });

export const inputPrompterSchema = z
  .object({
    functionId: z.string().min(1).max(128),
    sendFrom: z.string().max(10000),
    sendTo: z.string().max(10000),
    receiveFrom: z.string().max(10000),
    receiveTo: z.string().max(10000),
  })
  .strict();
export const dialogFieldSchema = z
  .object({
    key: z.string().max(128),
    parmID: z.string().max(128).optional(),
    prompt: inputPrompterSchema.optional(),
    chooser: z
      .object({
        kind: z.enum(['file', 'directory']),
        title: z.string().max(1000),
        extensions: z.string().max(1000),
        currentFolder: z.string().max(2048),
        filter: z.number().int().min(-1).max(1000).optional(),
      })
      .strict()
      .optional(),
    caption: z.string().max(1000),
    type: z.enum([
      'ALPHA',
      'KANJI',
      'TEXTAREA',
      'ZEROFILL',
      'NUMERIC',
      'DATE',
      'LISTBOX',
      'CHECKBOX',
      'PASSWORD',
    ]),
    area: z.number().int().min(-1).max(1),
    editable: z.boolean(),
    size: z.number().int().min(0).max(10000),
    decimal: z.number().int().min(0).max(20),
    value: z.json(),
    comment: z.string().max(2000),
    items: z.array(z.object({ label: z.string().max(1000), value: z.json() }).strict()).max(200),
    itemIndex: z.number().int().min(-1).max(199).optional(),
  })
  .strict();
export const scriptDialogSchema = z
  .object({
    kind: z.enum(['option', 'input']),
    title: z.string().max(1000),
    message: z.string().max(10000),
    options: z.array(z.string().max(1000)).max(200),
    fields: z.array(dialogFieldSchema).max(40),
    /** Requested dialog width in CSS pixels; the browser clamps it to the viewport. */
    width: z.number().int().optional(),
    messageHeight: z.number().int().min(0).max(10000).optional(),
  })
  .strict();
export type ScriptDialogField = Omit<z.infer<typeof dialogFieldSchema>, 'value' | 'items'> & {
  value: unknown;
  items: { label: string; value: unknown }[];
  /** Server-computed owning-runtime or malformed-mapping diagnostic. */
  promptDiagnostic?: string;
};
export type RecordControl = {
  /** Flag-only setError(true) is still a field error, without a message. */
  invalid?: boolean;
  editable: boolean;
  selectable: boolean;
  enabled: boolean;
  visible?: boolean;
  warning: string;
  error: string;
  color: string;
};
/** Host-classified caught exceptions, separate from guest RETURN_CODE/messages. */
export type ExecutionMessagePresentation = { messageSeverity?: 'error' };
export type CheckListDialog = ExecutionMessagePresentation & {
  kind: 'checklist';
  title: string;
  /** Requested pixel width, constrained to the viewport by the browser. */
  width?: number;
  message: string;
  options: string[];
  fields: ScriptDialogField[];
  rows: { key: string; label: string; selected: boolean }[];
};
export type RecordAction = 'edit' | 'copy' | 'delete' | 'check' | 'save' | 'call';
export type RecordButton = {
  id: string;
  caption: string;
  action?: RecordAction | 'close' | 'call' | 'output';
  number?: string;
  enabled: boolean;
  reason?: string;
};
export type RecordDialog = ExecutionMessagePresentation & {
  kind: 'record';
  functionId: string;
  title: string;
  message: string;
  messageKind: 'error' | 'success';
  options: string[];
  fields: ScriptDialogField[];
  mode: 'DISPLAY' | 'EDIT' | 'ADD' | 'COPY';
  values: RecordValues;
  controls: Record<string, RecordControl>;
  choices: FieldChoiceMap;
  /** Selected indices in the retained fixed choice offers, not inferred from draft text. */
  choiceItems?: Record<string, number>;
  actions: RecordAction[];
  buttons: RecordButton[];
  /** Setup eligibility is independent of a numbered button's enabled state. */
  buttonsWritable?: boolean;
  tabs?: { id: string; caption: string; enabled: boolean }[];
  tab?: string;
  recordLists?: Record<string, { label: string; key: RecordValues }[]>;
  captions?: Record<string, string>;
};
/** Native XF300 DialogCheckRead, suspended inside the same listing/transaction. */
export type HeaderReadDialog = ExecutionMessagePresentation & {
  kind: 'headerRead';
  functionId: string;
  tab: string;
  title: string;
  message: string;
  options: string[];
  fields: ScriptDialogField[];
  page: AppPage;
  nextRow: number;
  countUnit: number;
};
export type HeaderTreeDirection = 'forward' | 'reverse';
export type HeaderTreeAction = 'headerTreeExpand' | 'headerTreeSelect' | 'headerTreeDirection';
export function isHeaderTreeAction(action: string | undefined): action is HeaderTreeAction {
  return (
    action === 'headerTreeExpand' ||
    action === 'headerTreeSelect' ||
    action === 'headerTreeDirection'
  );
}
export type HeaderTreeNode = {
  id: string;
  label: string;
  status: 'available' | 'cycle' | 'missing';
  icon?: string;
  children?: HeaderTreeNode[];
};
export type HeaderTreeView = {
  direction: HeaderTreeDirection;
  root?: HeaderTreeNode;
  selected?: string;
};

export type HeaderDialog = ExecutionMessagePresentation & {
  kind: 'header';
  functionId: string;
  title: string;
  message: string;
  options: string[];
  fields: ScriptDialogField[];
  header: AppRecord;
  tree?: HeaderTreeView;
  tabs: { id: string; name: string; enabled: boolean }[];
  tab: string;
  /** Row double-click behavior of the current tab: return the row, call its function, or no selection. */
  rowMode: 'none' | 'return' | 'call';
  /** Checkbox marks of the current tab, owned by the invocation like the original row models. */
  checkedKeys: string[];
  query: ExecuteQuery;
  page?: AppPage;
  buttons: {
    id: string;
    caption: string;
    number?: string;
    action: string;
    enabled: boolean;
    reason?: string;
  }[];
};
export type UnloadedHeaderDialog = Omit<
  HeaderDialog,
  'kind' | 'header' | 'rowMode' | 'page' | 'checkedKeys'
> & {
  kind: 'unloaded-after-catch';
  headerValues: RecordValues;
  diagnostic: string;
};
export type BatchDialog = ExecutionMessagePresentation & {
  kind: 'batch';
  functionId: string;
  stage: 'main' | 'edit';
  title: string;
  message: string;
  options: string[];
  fields: ScriptDialogField[];
  parameters: RecordValues;
  filters: RecordValues;
  query?: ExecuteQuery;
  sort?: { source: string; direction: 'asc' | 'desc' };
  page?: AppPage;
  selected: NonNullable<ExecutionReply['selections']>;
  rows: AppRecord[];
  editOffset: number;
  editable: Record<string, boolean>[];
  lists: Record<string, { label: string; key: RecordValues }[]>[];
  choices: FieldChoiceMap;
  metadata: Pick<AppPage, 'filterDefaults' | 'fieldChoices' | 'filterPromptLists'> & {
    diagnostic?: string;
  };
  buttons: HeaderDialog['buttons'];
  dependencies: string[];
  batch?: import('./batch-grouping').BatchInput & { choices: FieldChoiceMap };
};
export type AggregateDialog = ExecutionMessagePresentation & {
  kind: 'aggregate';
  functionId: string;
  title: string;
  message: string;
  options: string[];
  fields: ScriptDialogField[];
  snapshot: AppAggregate;
  operations?: import('./aggregate-operations').AggregateOperations;
  /** Authoritative final definition slots, shared by click/key and reply validation. */
  buttons?: HeaderDialog['buttons'];
  input?: AggregateWrite;
  previews: Record<string, AppRecord>;
  /** Script-free row intent; only this turn may be discarded, never executed BC. */
  previewIntent?: { rowId: string; version: number };
  /** Only the host-injected borrowed removal presentation may expose this. */
  removalApproval?: true;
  /** The Web grid stages undoable deletes; authored REMOVE_ROW still requests approval. */
  gridRemovalDraft?: true;
  approvedRemovalRevisions?: string[];
  /** A confirmed DELETE veto left the native closing mark on this owner. */
  closingAfterDeleteVeto?: boolean;
  choices: { header: FieldChoiceMap; details: Record<string, FieldChoiceMap> };
};

/** Private borrowed XF310 protocol. Public executionReplySchema does not admit it. */
export const retainedAggregateRemovalRequestSchema = z.strictObject({
  stepId: z.uuid(),
  action: z.literal('aggregateRemove'),
  source: z.string().max(256).optional(),
  rowIndex: z.number().int().min(0).max(999),
  aggregate: aggregateWriteSchema,
});
/** Embedded CURRENT intents are delete rows; NEW rows keep their create identity
 * and are selected by index in this exact submitted draft. */
export const retainedAggregateCheckRequestSchema = z
  .strictObject({
    stepId: z.uuid(),
    action: z.literal('check'),
    aggregate: aggregateWriteSchema,
    values: z.strictObject({}),
    removeNewRows: z.array(z.number().int().min(0).max(999)).max(1000).optional(),
    // Validate a Web draft without translating its staged deletes into REMOVE_ROW.
    gridDraft: z.literal(true).optional(),
  })
  .refine(({ gridDraft, removeNewRows }) => !gridDraft || removeNewRows === undefined);
export type RetainedAggregateCheckRequest = z.infer<typeof retainedAggregateCheckRequestSchema>;
export const retainedAggregateRemovalReplySchema = z.strictObject({
  stepId: z.uuid(),
  approvalId: z.uuid(),
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  approve: z.boolean(),
});
export type RetainedAggregateRemovalRequest = z.infer<typeof retainedAggregateRemovalRequestSchema>;
export type RetainedAggregateRemovalReply = z.infer<typeof retainedAggregateRemovalReplySchema>;
export type AggregateRemovalApprovalDialog = ExecutionMessagePresentation & {
  kind: 'aggregateRemovalApproval';
  functionId: string;
  approvalId: string;
  revision: string;
  rowNumber: number;
  rowKind: 'current' | 'new';
  title: string;
  message: string;
  options: [];
  fields: [];
};
/** Session.getExtention: only a non-leading basename dot starts an extension.
 * Shared by chooser listings and reply validation; suffix lookup is separate. */
export function workspaceFileExtension(path: string): string | undefined {
  const name = path.replaceAll('\\', '/').split('/').at(-1)!,
    dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : undefined;
}
export type WorkspaceFileDialog = ExecutionMessagePresentation & {
  kind: 'workspaceFile';
  title: string;
  message: string;
  options: string[];
  fields: ScriptDialogField[];
  directory: string;
  extensions: string[];
  initial: string;
  files: { path: string; size: number; sha256: string }[];
};
export type TimerConsoleState = {
  title: string;
  mode: 'console' | 'now' | 'schedule';
  /** Server-local zone, not the browser's locale or time zone. */
  timeZone: string;
  schedule?: {
    time: string;
    repeat: boolean;
    runNow: boolean;
    runOnOffDays: boolean;
    armed: boolean;
    generation: number;
    target?: number;
    serverNow: number;
  };
  lines: string[];
  omitted: number;
  /** Process-log truncation is separate from visible status text. */
  processOmitted?: number;
  executed: boolean;
};
export type TimerConsoleDialog = ExecutionMessagePresentation & {
  kind: 'timerConsole';
  title: string;
  message: string;
  options: string[];
  fields: ScriptDialogField[];
  executed: boolean;
};
export type ScriptDialog = ExecutionMessagePresentation &
  (
    | TimerConsoleDialog
    | WorkspaceFileDialog
    | AggregateDialog
    | AggregateRemovalApprovalDialog
    | BatchDialog
    | CheckListDialog
    | RecordDialog
    | HeaderDialog
    | UnloadedHeaderDialog
    | HeaderReadDialog
    | (Omit<z.infer<typeof scriptDialogSchema>, 'fields'> & { fields: ScriptDialogField[] })
    | {
        kind: 'selection';
        functionId: string;
        referenceId?: string;
        /** Source-backed XF100 row behavior; reference pickers use single selection. */
        rowMode?: XF100SelectionMode;
        /** Derived from rowMode=multiple, never from RETURN_ROWS presence alone. */
        multiple?: boolean;
        allowNull?: boolean;
        /** Authoritative Position-resolved XF100 buttons, including visible dependencies. */
        buttons?: HeaderDialog['buttons'];
        /** LINKED warnings/errors are separate from the retained list return message. */
        actionError?: string;
        selected?: { key: RecordValues; revision: string }[];
        /** Last explicitly loaded page, retained with the suspended invocation across browser reloads. */
        page?: AppPage;
        lastQuery?: ExecuteQuery;
        continuationUsesSubmittedFilters?: boolean;
        /** Unsearched filter input retained while a filter prompt suspends this list. */
        filterDraft?: RecordValues;
        /** Prepared without listing rows or executing list read rules. */
        metadata?: Pick<AppPage, 'filterDefaults' | 'fieldChoices' | 'filterPromptLists'> & {
          diagnostic?: string;
        };
        title: string;
        message: string;
        options: string[];
        fields: ScriptDialogField[];
        parameters: RecordValues;
      }
  );
export const executionQuerySchema = z
  .object({
    stepId: z.uuid(),
    query: executeQuerySchema,
  })
  .strict();
/** Retained row identities are checked against the server's offered row and
 * revision. Validate entries before building a record: z.record drops __proto__. */
export const executionSelectionKeySchema = z
  .custom<Record<string, unknown>>((value) => {
    if (!value || typeof value !== 'object') return false;
    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  })
  .transform((value) => Object.entries(value))
  .pipe(z.array(z.tuple([recordValuesSchema.keyType, recordValuesSchema.valueType])))
  .transform((entries) => Object.fromEntries(entries));

export const executionReplySchema = z
  .object({
    stepId: z.uuid(),
    cancel: z.boolean().default(false),
    action: z
      .enum([
        'save',
        'check',
        'edit',
        'copy',
        'delete',
        'prompt',
        'reference',
        'call',
        'returnRows',
        'returnNull',
        'selectionPrompt',
        'inputPrompt',
        'selectionButton',
        'selectionLink',
        'recordButton',
        'selectionQuery',
        'recordTab',
        'recordList',
        'recordZip',
        'headerTab',
        'headerButton',
        'headerQuery',
        'headerPrompt',
        'headerRow',
        'headerRows',
        'headerCheck',
        'headerLink',
        'headerTreeExpand',
        'headerTreeSelect',
        'headerTreeDirection',
        'batchQuery',
        'batchSelect',
        'batchSort',
        'batchButton',
        'batchEdit',
        'batchCheck',
        'batchPrompt',
        'batchCellPrompt',
        'batchList',
        'batchFieldPrompt',
        'batchFieldList',
        'aggregateRow',
        'aggregateRowPrepare',
        'aggregateRowDiscard',
        'aggregateReload',
        'aggregateRemove',
        'aggregateOutput',
        'aggregateAddition',
      ])
      .optional(),
    aggregate: aggregateWriteSchema.optional(),
    aggregateAddition: aggregateAdditionSchema.optional(),
    aggregatePromptRow: z.number().int().min(0).max(999).optional(),
    row: z
      .object({
        rowId: z.uuid(),
        version: z.number().int().positive(),
        values: recordValuesSchema,
        header: recordValuesSchema.optional(),
        offerRevision: z.string().length(64).optional(),
      })
      .strict()
      .optional(),
    source: z.string().max(256).optional(),
    batchValues: recordValuesSchema.optional(),
    batchFollowUp: z.boolean().optional(),
    batchBinaryInputs: z.array(z.string().max(256)).max(200).optional(),
    /** Explicit file choices, including reselecting identical bytes. */
    binaryInputs: z.array(z.string().max(256)).max(200).optional(),
    /** Explicit record choices only; -1 is the blank option. */
    recordChoiceItems: z.record(z.string().max(128), z.number().int().min(-1).max(999)).optional(),
    query: executeQuerySchema.optional(),
    choice: z.number().int().min(0).max(999).optional(),
    checked: z.array(z.string().max(128)).optional(),
    inputItems: z.record(z.string().max(128), z.number().int().min(-1).max(199)).optional(),
    selection: z
      .object({ key: executionSelectionKeySchema, revision: z.string().max(256) })
      .strict()
      .optional(),
    selections: z
      .array(z.object({ key: executionSelectionKeySchema, revision: z.string().max(256) }).strict())
      .optional(),
    selectionDelta: z
      .object({
        select: z.boolean(),
        rows: z.array(
          z.object({ key: recordValuesSchema, revision: z.string().max(256) }).strict(),
        ),
      })
      .strict()
      .optional(),
    editOffset: z.number().int().nonnegative().optional(),
    edits: z
      .array(
        z
          .object({
            key: recordValuesSchema,
            revision: z.string().max(256),
            values: recordValuesSchema,
            binaryInputs: z.array(z.string().max(256)).max(200).optional(),
          })
          .strict(),
      )
      .optional(),
    values: scriptParametersSchema.default({}),
  })
  .strict()
  .superRefine((input, context) => {
    // Other frames retain their existing 200-row contract; XF110 keeps a single
    // server-owned target set with no business cardinality cap.
    if (!input.action?.startsWith('batch')) {
      if (input.selections && input.selections.length > 200)
        context.addIssue({
          code: 'custom',
          path: ['selections'],
          message: '選択行は200件までです。',
        });
      if (
        input.selectionDelta ||
        input.editOffset !== undefined ||
        input.batchBinaryInputs?.length ||
        input.edits?.some((edit) => edit.binaryInputs?.length)
      )
        context.addIssue({ code: 'custom', message: 'この画面では一括状態を変更できません。' });
    }
  });
export type ExecutionReply = Omit<z.infer<typeof executionReplySchema>, 'values'> & {
  values: ScriptParameters;
};
const resultNumberTokenSchema = z.enum(['-0', 'NaN', 'Infinity', '-Infinity']);
export const executionResultNumbersSchema = z.array(z.tuple([z.string(), resultNumberTokenSchema]));
export type ExecutionResultNumbers = z.infer<typeof executionResultNumbersSchema>;

/** Restore exceptional top-level Numbers from a POST reply/GET run JSON result.
 * Finite values and exact $xteaLong envelopes already travel in result itself. */
export function restoreExecutionResult(state: Pick<ExecutionState, 'result' | 'resultNumbers'>) {
  if (!state.result || !state.resultNumbers) return state.result;
  const result = { ...state.result };
  for (const [key, token] of state.resultNumbers) {
    if (!Object.hasOwn(result, key)) continue;
    if (token === '-0' && result[key] === 0) result[key] = -0;
    else if (
      (token === 'NaN' || token === 'Infinity' || token === '-Infinity') &&
      result[key] === null
    )
      result[key] = Number(token);
  }
  return result;
}

export type ExecutionProgress = {
  functionId: string;
  frameId: string;
  text: string;
  max: number;
  value: number;
};

export type ExecutionState = {
  progress?: ExecutionProgress[];
  activityLogUnavailable?: true;
  /** Borrowed XF310 child: restore the retained parent rather than presenting a standalone run. */
  aggregateOwner?: { functionId: string; key: RecordValues };
  /** Ordinary retained XF310 key also survives nested child dialogs on reload. */
  aggregateKey?: RecordValues;
  /** The root XF310 SAVE completed; cancel and write-fault closes can also return 20. */
  aggregateSaved?: true;
  id: string;
  functionId: string;
  status: 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
  /** Monotonic owner-state version, for fencing out-of-order snapshots. */
  sequence?: number;
  commits: number;
  logs: string[];
  /** Host-classified exception log entries; never inferred from code99 or text. */
  errorDiagnostics?: string[];
  /** Positions of classified log entries, so identical guest text stays ordinary. */
  errorLogIndices?: number[];
  /** Visible XF000 console is separate from the process log. */
  console?: TimerConsoleState;
  /** Armed ancestor reservations can be stopped without dismissing the active child. */
  suspendedTimers?: { title: string; generation: number }[];
  error?: string;
  /** A parked host checkpoint, not a native close or a successful result Map. */
  checkpointConflict?: { checkpointId: string; message: string };
  result?: ScriptParameters;
  /** Additive [own result key, Number token] pairs for scalars not preserved by JSON. */
  resultNumbers?: ExecutionResultNumbers;
  /** Opaque IDs only; bytes are served by the authenticated project/run output route. */
  hostLinks?: string[];
  outputs?: {
    id: string;
    name: string;
    mime: 'application/pdf' | 'application/octet-stream';
    size: number;
    /** Originating report definition, never the caller or an image reference. */
    reportFunction?: { id: string; name: string };
    /** Recoverable output diagnostics, also present in the run's messages. */
    warnings?: string[];
  }[];
  pending?: { stepId: string; dialog: ScriptDialog };
};
