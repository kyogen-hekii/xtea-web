import { z } from 'zod';
import {
  type ScriptParameters,
  executionResultNumbersSchema,
  executionSelectionKeySchema,
  listChildMessage,
  isLongTransfer,
  ownedAggregateWriteResponseSchema,
  type OwnedAggregateWriteResponse,
  type AggregateWrite,
  type AppPage,
  type AppAggregate,
  type HeaderTreeNode,
  type AggregateAdditionState,
  type ExecutionState,
  type ModelDocument,
  type ModelFunction,
} from '@xtea/model';
import { StorageError, type ProjectStore, type SyncAggregateOutcome } from '@xtea/storage';
import { credentialSource, definitionSecrets, runtimeDisplayText } from './runtime-presentation';

/**
 * A retained execution is not a wire DTO: future runtime fields may contain VM,
 * script or connection state. These schemas explicitly project every envelope,
 * dialog and nested structural object. Zod's object projection strips unknown
 * properties; only declared business maps/JSON values keep dynamic keys.
 *
 * Credential filtering is meaningful only for maps whose field source and table
 * are known. Script parameter/result JSON is not such a map. The persistent
 * connection SQL policy guards credential sources before aliases, VM values or
 * generated output can observe their bytes; this projection is defense in depth.
 */
export function runtimeExecutionPresentation(
  state: ExecutionState,
  document: ModelDocument,
  secrets: readonly string[] = [],
): ExecutionState {
  return runtimeProjection(state, document, secrets) as ExecutionState;
}

/** The sync owner supplies settled outcomes only; capabilities and pending
 * conflict details never become part of the HTTP response. */
export function ownedAggregateWritePresentation(
  outcome: SyncAggregateOutcome,
  document: ModelDocument,
  fn: ModelFunction,
): OwnedAggregateWriteResponse {
  const secrets = definitionSecrets(document);
  if (outcome.kind === 'checkpoint-conflict')
    return ownedAggregateWriteResponseSchema.parse({
      kind: outcome.kind,
      message: '確定できませんでした。未確定の変更は保持されています。',
    });
  if (outcome.kind === 'closed') {
    const view = runtimeExecutionPresentation(
      {
        id: 'projection',
        functionId: fn.id,
        status: 'completed',
        commits: 0,
        logs: outcome.diagnostics,
        result: outcome.returnMap,
      },
      document,
      secrets,
    );
    return ownedAggregateWriteResponseSchema.parse({
      kind: 'closed',
      result: view.result,
      diagnostics: view.logs,
    });
  }
  const { value } = outcome;
  if (value.kind === 'invalid')
    throw new StorageError(runtimeDisplayText(value.message, secrets), 422, value.field);
  if (value.kind === 'removal-reviewed')
    return ownedAggregateWriteResponseSchema.parse({
      kind: value.kind,
      input: runtimeProjection(undefined, document, secrets, {
        kind: 'write',
        value: value.input,
        fn,
      }),
      message: runtimeDisplayText(value.message, secrets),
    });
  return ownedAggregateWriteResponseSchema.parse(
    value.kind === 'updated'
      ? {
          kind: 'updated',
          key: Object.fromEntries(
            Object.entries(value.key).filter(
              ([source]) => !credentialSource(document, fn.table, source),
            ),
          ),
        }
      : value,
  );
}

/** The retained workspace owner may present REMOVE_ROW approval and grid drafts.
 * Legacy execution presentation must not advertise those capabilities. */
export function borrowedRemovalPresentation(
  state: ExecutionState,
  document: ModelDocument,
  secrets: readonly string[] = [],
): ExecutionState {
  return runtimeProjection(
    state,
    document,
    secrets,
    undefined,
    'borrowed-removal',
  ) as ExecutionState;
}

/** The same explicit record/page projection applies to a standalone selection
 * query; it must not bypass the retained dialog's structural boundary. */
export function runtimeExecutionPagePresentation(
  value: AppPage,
  document: ModelDocument,
  table: string | undefined,
  secrets: readonly string[] = [],
  retainedSelection = false,
): AppPage {
  return runtimeProjection(undefined, document, secrets, {
    kind: 'page',
    value,
    table,
    retainedSelection,
  }) as AppPage;
}

/** Reuse the retained aggregate schema for standalone aggregate routes. The
 * wrapper contains only locally constructed protocol placeholders; the returned
 * value is the explicitly projected snapshot, never the synthetic envelope. */
export function runtimeAggregatePresentation(
  value: AppAggregate,
  document: ModelDocument,
  fn: ModelFunction,
  secrets: readonly string[] = [],
): AppAggregate {
  if (
    fn.type !== 'XF310' ||
    fn.details.filter((detail) => detail.id === value.detailId).length !== 1
  )
    throw new StorageError('実行状態を安全に表示できません。', 409);
  const state: ExecutionState = {
    id: 'projection',
    functionId: fn.id,
    status: 'waiting',
    commits: 0,
    logs: [],
    pending: {
      stepId: 'projection',
      dialog: {
        kind: 'aggregate',
        functionId: fn.id,
        title: '',
        message: '',
        options: [],
        fields: [],
        snapshot: value,
        previews: {},
        choices: { header: {}, details: {} },
      },
    },
  };
  const projected = runtimeExecutionPresentation(state, document, secrets).pending?.dialog;
  if (!projected || projected.kind !== 'aggregate')
    throw new StorageError('実行状態を安全に表示できません。', 409);
  return projected.snapshot;
}

export function runtimeAggregateAdditionPresentation(
  value: AggregateAdditionState,
  document: ModelDocument,
  fn: ModelFunction,
  secrets: readonly string[] = [],
): AggregateAdditionState {
  const detail = fn.details[0];
  if (!detail) throw new StorageError('実行状態を安全に表示できません。', 409);
  const snapshot: AppAggregate = {
    header: { key: {}, revision: '', values: {} },
    detailId: detail.id,
    rows: [],
    revision: '',
    definitionRevision: 0,
    rowAddition: value,
  };
  return runtimeAggregatePresentation(snapshot, document, fn, secrets).rowAddition!;
}

export function runtimeAggregatePreviewPresentation(
  value: ReturnType<ProjectStore['previewAggregateRow']>,
  document: ModelDocument,
  fn: ModelFunction,
  secrets: readonly string[] = [],
): ReturnType<ProjectStore['previewAggregateRow']> {
  const detail = fn.details[0];
  if (!detail) throw new StorageError('実行状態を安全に表示できません。', 409);
  const snapshot: AppAggregate = {
    header: value.headerOffer,
    detailId: detail.id,
    rows: [],
    revision: '',
    definitionRevision: 0,
    previews: { item: value },
  };
  const projected = runtimeAggregatePresentation(snapshot, document, fn, secrets);
  if (!projected.previews?.item) throw new StorageError('実行状態を安全に表示できません。', 409);
  return { ...projected.previews.item, headerOffer: projected.header };
}

export function runtimeFieldOptionsPresentation(
  value: ReturnType<ProjectStore['applicationFieldOptions']>,
  document: ModelDocument,
  fn: ModelFunction,
  secrets: readonly string[] = [],
): ReturnType<ProjectStore['applicationFieldOptions']> {
  return runtimeProjection(undefined, document, secrets, {
    kind: 'fieldOptions',
    value,
    fn,
  }) as ReturnType<ProjectStore['applicationFieldOptions']>;
}

function runtimeProjection(
  state: ExecutionState | undefined,
  document: ModelDocument,
  secrets: readonly string[],
  standalone?:
    | { kind: 'page'; value: AppPage; table: string | undefined; retainedSelection: boolean }
    | { kind: 'write'; value: AggregateWrite; fn: ModelFunction }
    | {
        kind: 'fieldOptions';
        value: ReturnType<ProjectStore['applicationFieldOptions']>;
        fn: ModelFunction;
      },
  policy?: 'borrowed-removal',
): ExecutionState | AppPage | AggregateWrite | ReturnType<ProjectStore['applicationFieldOptions']> {
  const text = z.string().transform((value) => runtimeDisplayText(value, secrets));
  const str = z.string();
  const bool = z.boolean();
  const num = z.number();
  const fail = () => new StorageError('実行状態を安全に表示できません。', 409);
  // Fixed protocol maps still reject keys the offer/reply schemas cannot round-trip.
  // Business result JSON instead uses a separate, key-preserving projector below.
  const assertDynamicKeys = (input: unknown, seen = new Set<object>()) => {
    if (!input || typeof input !== 'object') return;
    if (seen.has(input) || Object.hasOwn(input, '__proto__')) throw fail();
    seen.add(input);
    for (const value of Object.values(input)) assertDynamicKeys(value, seen);
    seen.delete(input);
  };
  const json = z.unknown().transform((input) => {
    assertDynamicKeys(input);
    return z.json().parse(input);
  });
  const resultJson = (input: unknown, seen = new Set<object>()): unknown => {
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return input;
    if (typeof input === 'number' && Number.isFinite(input)) return input;
    if (!input || typeof input !== 'object' || seen.has(input)) throw fail();
    const prototype: unknown = Object.getPrototypeOf(input);
    const array = Array.isArray(input);
    if (!array && prototype !== null && prototype !== Object.prototype) throw fail();
    seen.add(input);
    const output: ScriptParameters = Object.create(null);
    for (const key of Object.keys(input)) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw fail();
      output[key] = resultJson(descriptor.value, seen);
    }
    seen.delete(input);
    return array ? Array.from({ length: input.length }, (_, i) => output[i] ?? null) : output;
  };
  const parameters = z.unknown().transform((input): ScriptParameters => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail();
    return resultJson(input) as ScriptParameters;
  });
  const safeDisplayValue = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(safeDisplayValue)
      : value && typeof value === 'object'
        ? '[object Object]'
        : value;
  const dynamicRecord = <T>(schema: z.ZodType<T>) =>
    z.unknown().transform((input) => {
      if (input && typeof input === 'object' && Object.hasOwn(input, '__proto__')) throw fail();
      return z.record(str, schema).parse(input);
    });

  // Only sources resolved to the configured table are legacy credentials.
  // Unrelated business tables may have PASSWORD, SALT, DIGEST or TXPASSWORD.
  const isCredential = (table: string | undefined, source: string) =>
    credentialSource(document, table, source);
  const functionOf = (id: string): ModelFunction | undefined => {
    const found = document.functions.filter((fn) => fn.id === id);
    if (document.attributes.UserTable && found.length !== 1) throw fail();
    return found.length === 1 ? found[0] : undefined;
  };
  const map = <T>(schema: z.ZodType<T>, table?: string) =>
    dynamicRecord(schema).transform((value) => {
      // Do not return a partial row, selection key or control map: those keys
      // drive subsequent replies. A credential-bearing source makes this entire
      // snapshot unrepresentable, not a successful but broken projection.
      if (Object.keys(value).some((key) => isCredential(table, key))) throw fail();
      return value;
    });
  const values = (table?: string) => map(z.string().nullable(), table);
  // A retained XF100 selector can round-trip literal offered keys; its
  // selectionKeys are server-owned return columns, not editable fields.
  const selectionValues = (table?: string) =>
    parameters.pipe(executionSelectionKeySchema).transform((value) => {
      if (Object.keys(value).some((key) => isCredential(table, key))) throw fail();
      return value;
    });
  const selectionKey = (table?: string, retainedSelection = false) =>
    retainedSelection ? selectionValues(table) : values(table);
  const selected = (table?: string, retainedSelection = false) =>
    z.object({ key: selectionKey(table, retainedSelection), revision: str });
  const item = z.object({ value: str, label: text });
  const choices = (table?: string) =>
    map(z.object({ kind: z.enum(['values', 'kubun', 'boolean']), items: z.array(item) }), table);
  const promptLists = dynamicRecord(
    z.object({
      mode: z.enum(['assist', 'optional', 'required', 'boolean']),
      source: z.enum(['records', 'values', 'kubun', 'boolean']),
      items: z.array(item),
    }),
  );
  const fieldState = z.object({
    color: str,
    enabled: bool,
    editable: bool,
    error: text,
    warning: text,
    invalid: bool,
    valueList: z.array(str).nullable(),
  });
  const record = (table?: string, retainedSelection = false) =>
    z.object({
      key: selectionKey(table, retainedSelection),
      revision: str,
      values: values(table),
      displayValues: values(table).optional(),
      replyValues: values(table).optional(),
      replyReadNulls: z
        .array(str)
        .transform((ids) => {
          if (ids.some((id) => isCredential(table, id))) throw fail();
          return ids;
        })
        .optional(),
      selectionKeys: selectionKey(table, retainedSelection).optional(),
      fieldChoices: choices(table).optional(),
      fieldStates: map(fieldState, table).optional(),
    });
  const metadata = (table?: string) => ({
    filterDefaults: values(table).optional(),
    fieldChoices: choices(table).optional(),
    filterPromptLists: promptLists.optional(),
  });
  const page = (table?: string, retainedSelection = false) =>
    z.object({
      records: z.array(record(table, retainedSelection)),
      total: num,
      offset: num,
      limit: num,
      ...metadata(table),
      readCount: num.optional(),
      hasMore: bool.optional(),
      pagedRead: bool.optional(),
      loadedCount: num.optional(),
      missingCount: num.optional(),
    });
  if (standalone && standalone.kind !== 'write') {
    try {
      if (standalone.kind === 'page')
        return page(standalone.table, standalone.retainedSelection).parse(standalone.value);
      const fn = standalone.fn;
      const detailChoices = dynamicRecord(z.unknown()).transform((items) =>
        Object.fromEntries(
          Object.entries(items).map(([id, value]) => {
            const detail = fn.details.filter((item) => item.id === id);
            if (detail.length !== 1) throw fail();
            return [id, choices(detail[0]!.table).parse(value)];
          }),
        ),
      );
      return z
        .object({
          revision: num,
          header: choices(fn.table),
          details: detailChoices,
          filterMetadata: z
            .object({ ...metadata(fn.table), diagnostic: text.optional() })
            .optional(),
        })
        .parse(standalone.value) as ReturnType<ProjectStore['applicationFieldOptions']>;
    } catch (error) {
      if (error instanceof StorageError) throw error;
      if (error instanceof z.ZodError || error instanceof TypeError || error instanceof RangeError)
        throw fail();
      throw error;
    }
  }
  const query = (table?: string) => {
    // Serialized filter/parameter maps are protocol strings: never rewrite them.
    // If a known credential source is present, explicitly refuse this snapshot.
    const opaqueMap = str.superRefine((value, ctx) => {
      if (!document.attributes.UserTable) return;
      try {
        const parsed: unknown = JSON.parse(value);
        if (
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          Object.keys(parsed).some((key) => isCredential(table, key))
        )
          ctx.addIssue({ code: 'custom', message: 'unsafe source' });
      } catch (error) {
        if (error instanceof StorageError) throw error;
      }
    });
    return z.object({
      search: str.optional(),
      offset: num.optional(),
      sort: str.optional(),
      direction: z.enum(['asc', 'desc']).optional(),
      reverseOrder: z.union([bool, z.enum(['true', 'false'])]).optional(),
      filters: opaqueMap.optional(),
      parameters: opaqueMap.optional(),
      more: z.union([bool, z.enum(['true', 'false'])]).optional(),
      readAll: z.union([bool, z.enum(['true', 'false'])]).optional(),
      refresh: str.optional(),
      remember: z.union([bool, z.enum(['true', 'false'])]).optional(),
    });
  };
  const button = z.object({
    id: str,
    caption: text,
    action: str.optional(),
    number: str.optional(),
    enabled: bool,
    reason: text.optional(),
  });
  const prompter = z.object({
    functionId: str,
    sendFrom: str,
    sendTo: str,
    receiveFrom: str,
    receiveTo: str,
  });
  const field = z
    .object({
      key: str,
      parmID: str.optional(),
      prompt: prompter.optional(),
      chooser: z
        .object({
          kind: z.enum(['file', 'directory']),
          title: text,
          extensions: text,
          currentFolder: z.string().transform(() => ''),
          filter: num.optional(),
        })
        .optional(),
      caption: text,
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
      area: num,
      editable: bool,
      size: num,
      decimal: num,
      value: json,
      comment: text,
      items: z.array(z.object({ label: text, value: json })),
      itemIndex: num.optional(),
      promptDiagnostic: text.optional(),
    })
    .transform((value) =>
      value.type === 'PASSWORD'
        ? {
            ...value,
            value: '',
            items: [],
            ...(value.itemIndex === undefined ? {} : { itemIndex: -1 }),
          }
        : value,
    );
  const common = { title: text, message: text, options: z.array(text), fields: z.array(field) };
  const control = z.object({
    invalid: bool.optional(),
    editable: bool,
    selectable: bool,
    enabled: bool,
    visible: bool.optional(),
    warning: text,
    error: text,
    color: str,
  });
  const lists = (table?: string) =>
    map(z.array(z.object({ label: text, key: values(table) })), table);
  const captionMap = (table?: string) => map(text, table);
  const editableMap = (table?: string) => map(bool, table);
  const write = (header?: string, detail?: string) =>
    z.object({
      offerRevision: str.optional(),
      definitionRevision: num,
      key: values(header),
      revision: str,
      header: values(header),
      headerBinaryInputs: z.array(str).optional(),
      rows: z.array(
        z.object({
          operation: z.enum(['create', 'update', 'delete']),
          values: values(detail),
          key: values(detail).optional(),
          revision: str.optional(),
          rowId: str.optional(),
          binaryInputs: z.array(str).optional(),
        }),
      ),
    });
  if (standalone?.kind === 'write') {
    const projected = write(standalone.fn.table, standalone.fn.details[0]?.table).safeParse(
      standalone.value,
    );
    if (!projected.success) throw fail();
    return projected.data;
  }
  const draft = (header?: string, detail?: string) =>
    write(header, detail).pick({ header: true, rows: true });

  if (!state) throw fail();
  const pending = state.pending;
  let dialog: ExecutionState['pending'] | undefined;
  try {
    if (pending) {
      const raw = pending.dialog;
      const fn = 'functionId' in raw ? functionOf(raw.functionId) : functionOf(state.functionId);
      const table = fn?.table;
      const detail = fn?.details[0]?.table;
      let projected: unknown;
      switch (raw.kind) {
        case 'option':
        case 'input':
          projected = z
            .object({
              kind: z.enum(['option', 'input']),
              ...common,
              width: num.optional(),
              messageHeight: num.optional(),
            })
            .parse(raw);
          break;
        case 'checklist':
          projected = z
            .object({
              kind: z.literal('checklist'),
              ...common,
              width: num.optional(),
              rows: z.array(z.object({ key: str, label: text, selected: bool })),
            })
            .parse(raw);
          break;
        case 'workspaceFile':
          projected = z
            .object({
              kind: z.literal('workspaceFile'),
              ...common,
              directory: str,
              extensions: z.array(str),
              initial: str,
              files: z.array(z.object({ path: str, size: num, sha256: str })),
            })
            .parse(raw);
          break;
        case 'timerConsole':
          projected = z
            .object({ kind: z.literal('timerConsole'), ...common, executed: bool })
            .parse(raw);
          break;
        case 'selection':
          projected = z
            .object({
              kind: z.literal('selection'),
              functionId: str,
              referenceId: str.optional(),
              rowMode: z.enum(['none', 'single', 'multiple', 'detail']).optional(),
              multiple: bool.optional(),
              allowNull: bool.optional(),
              continuationUsesSubmittedFilters: bool.optional(),
              buttons: z.array(button).optional(),
              actionError: text.optional(),
              selected: z.array(selected(table, !raw.referenceId)).optional(),
              page: page(table, !raw.referenceId).optional(),
              lastQuery: query(table).optional(),
              filterDraft: values(table).optional(),
              metadata: z.object({ ...metadata(table), diagnostic: text.optional() }).optional(),
              ...common,
              parameters: values(table),
            })
            .parse(raw);
          break;
        case 'record':
          projected = z
            .object({
              kind: z.literal('record'),
              functionId: str,
              ...common,
              messageKind: z.enum(['error', 'success']),
              mode: z.enum(['DISPLAY', 'EDIT', 'ADD', 'COPY']),
              values: values(table),
              controls: map(control, table),
              choices: choices(table),
              choiceItems: map(z.number().int().min(-1).max(999), table).optional(),
              actions: z.array(z.enum(['edit', 'copy', 'delete', 'check', 'save', 'call'])),
              buttons: z.array(button),
              buttonsWritable: bool.optional(),
              tabs: z.array(z.object({ id: str, caption: text, enabled: bool })).optional(),
              tab: str.optional(),
              recordLists: lists(table).optional(),
              captions: captionMap(table).optional(),
            })
            .parse(raw);
          break;
        case 'headerRead': {
          const rowTable = fn?.details.find((item) => item.id === raw.tab)?.table ?? detail;
          projected = z
            .object({
              kind: z.literal('headerRead'),
              functionId: str,
              tab: str,
              ...common,
              page: page(rowTable),
              nextRow: num,
              countUnit: num,
            })
            .parse(raw);
          break;
        }
        case 'unloaded-after-catch': {
          if (fn?.type !== 'XF300') throw fail();
          projected = z
            .object({
              kind: z.literal('unloaded-after-catch'),
              functionId: str,
              ...common,
              headerValues: values(table),
              diagnostic: text,
              tabs: z.array(z.object({ id: str, name: text, enabled: bool })),
              tab: str,
              query: query(table),
              buttons: z.array(button),
            })
            .parse(raw);
          break;
        }
        case 'header': {
          const treeNode: z.ZodType<HeaderTreeNode> = z.lazy(() =>
            z.object({
              id: str,
              label: text,
              status: z.enum(['available', 'missing', 'cycle']),
              icon: str.transform(() => 'offered').optional(),
              children: z.array(treeNode).optional(),
            }),
          );
          const rowTable = fn?.details.find((item) => item.id === raw.tab)?.table ?? detail;
          projected = z
            .object({
              kind: z.literal('header'),
              functionId: str,
              ...common,
              header: record(table),
              tabs: z.array(z.object({ id: str, name: text, enabled: bool })),
              tab: str,
              rowMode: z.enum(['none', 'return', 'call']),
              checkedKeys: z.array(str),
              tree: z
                .object({
                  direction: z.enum(['forward', 'reverse']),
                  selected: str.optional(),
                  root: treeNode.optional(),
                })
                .optional(),
              query: query(rowTable),
              page: page(rowTable).optional(),
              buttons: z.array(button),
            })
            .parse(raw);
          break;
        }
        case 'batch': {
          const batchTable = fn?.attributes.BatchTable;
          const batch = z.object({
            values: values(batchTable),
            editable: editableMap(batchTable),
            captions: captionMap(batchTable),
            fieldStates: map(fieldState, batchTable).optional(),
            lists: lists(batchTable).optional(),
            followUp: z.object({ caption: text, selected: bool }).optional(),
            choices: choices(batchTable),
          });
          projected = z
            .object({
              kind: z.literal('batch'),
              functionId: str,
              stage: z.enum(['main', 'edit']),
              ...common,
              parameters: values(table),
              filters: values(table),
              query: query(table).optional(),
              sort: z.object({ source: str, direction: z.enum(['asc', 'desc']) }).optional(),
              page: page(table).optional(),
              selected: z.array(selected(table)),
              rows: z.array(record(table)),
              editOffset: num,
              editable: z.array(editableMap(table)),
              lists: z.array(lists(table)),
              choices: choices(table),
              metadata: z.object({ ...metadata(table), diagnostic: text.optional() }),
              buttons: z.array(button),
              dependencies: z.array(str),
              batch: batch.optional(),
            })
            .parse(raw);
          break;
        }
        case 'aggregateRemovalApproval':
          if (policy !== 'borrowed-removal' || fn?.type !== 'XF310' || state.status !== 'waiting')
            throw fail();
          z.uuid().parse(pending.stepId);
          projected = z
            .object({
              kind: z.literal('aggregateRemovalApproval'),
              functionId: str,
              title: text,
              message: text,
              approvalId: z.uuid(),
              revision: str.regex(/^[0-9a-f]{64}$/),
              rowNumber: num.int().min(1).max(1000),
              rowKind: z.enum(['current', 'new']),
              options: z.tuple([]),
              fields: z.tuple([]),
            })
            .parse(raw);
          break;
        case 'aggregate': {
          const rowTable =
            fn?.details.find((item) => item.id === raw.snapshot.detailId)?.table ?? detail;
          const candidateTable = fn?.addRowList?.table;
          const addition = z.object({
            draft: draft(table, rowTable).optional(),
            offerId: str.optional(),
            candidates: z.array(record(candidateTable)).optional(),
            page: page(candidateTable).optional(),
            added: z
              .array(
                z.object({
                  rowId: str,
                  version: num,
                  values: values(rowTable),
                  offer: record(rowTable),
                }),
              )
              .optional(),
            headerOffer: record(table).optional(),
            detailOffers: z.array(record(rowTable)).optional(),
            previews: dynamicRecord(record(rowTable)).optional(),
            candidateSearch: text.optional(),
            filterDraft: values(candidateTable).optional(),
            returnTo: str.optional(),
            child: z
              .unknown()
              .transform((value) =>
                runtimeExecutionPresentation(value as ExecutionState, document, secrets),
              )
              .optional(),
          });
          const snapshot = z.object({
            frameId: str.optional(),
            offerRevision: str.optional(),
            previews: dynamicRecord(record(rowTable)).optional(),
            previewVersions: dynamicRecord(num).optional(),
            rowAddition: addition.optional(),
            header: record(table),
            detailId: str,
            rows: z.array(record(rowTable)),
            revision: str,
            definitionRevision: num,
          });
          projected = z
            .object({
              kind: z.literal('aggregate'),
              functionId: str,
              ...common,
              snapshot,
              operations: z
                .object({ save: bool, check: bool, add: bool, remove: bool, delete: bool })
                .optional(),
              buttons: z.array(button).optional(),
              input: write(table, rowTable).optional(),
              previews: dynamicRecord(record(rowTable)),
              previewIntent: z.object({ rowId: str, version: num }).optional(),
              ...(policy === 'borrowed-removal' && fn?.type === 'XF310'
                ? {
                    removalApproval: z.literal(true).optional(),
                    gridRemovalDraft: z.literal(true).optional(),
                    approvedRemovalRevisions: z.array(str).max(1000).optional(),
                  }
                : {}),
              closingAfterDeleteVeto: bool.optional(),
              choices: z.object({
                // applicationFieldOptions also supplies the applied revision;
                // it is present on the real wire even though AggregateDialog's
                // narrower type currently mentions only header/details.
                revision: num.optional(),
                header: choices(table),
                details: dynamicRecord(choices(rowTable)),
              }),
            })
            .parse(raw);
          break;
        }
        default:
          // New protocol variants must be reviewed and explicitly projected.
          throw fail();
      }
      dialog = {
        stepId: str.parse(pending.stepId),
        dialog: projected as NonNullable<ExecutionState['pending']>['dialog'],
      };
    }
    const ownerTable = state.aggregateOwner && functionOf(state.aggregateOwner.functionId)?.table;
    const rootTable = (state.aggregateKey && functionOf(state.functionId)?.table) || undefined;
    const envelope = z
      .object({
        aggregateOwner: z.object({ functionId: str, key: values(ownerTable) }).optional(),
        aggregateKey: values(rootTable).optional(),
        aggregateSaved: z.literal(true).optional(),
        id: str,
        functionId: str,
        status: z.enum(['running', 'waiting', 'completed', 'failed', 'cancelled']),
        sequence: num.optional(),
        progress: z
          .array(z.object({ functionId: str, frameId: str, text, max: num, value: num }))
          .max(16)
          .optional(),
        activityLogUnavailable: z.literal(true).optional(),
        commits: num,
        logs: z.array(text),
        hostLinks: z
          .array(
            z
              .string()
              .url()
              .refine((url) => ['http:', 'https:'].includes(new URL(url).protocol)),
          )
          .optional(),
        console: z
          .object({
            title: text,
            mode: z.enum(['console', 'now', 'schedule']),
            timeZone: str,
            schedule: z
              .object({
                time: str,
                repeat: bool,
                runNow: bool,
                runOnOffDays: bool,
                armed: bool,
                generation: num,
                target: num.optional(),
                serverNow: num,
              })
              .optional(),
            lines: z.array(text),
            omitted: num,
            processOmitted: num.optional(),
            executed: bool,
          })
          .optional(),
        suspendedTimers: z.array(z.object({ title: text, generation: num })).optional(),
        error: text.optional(),
        checkpointConflict: z.object({ checkpointId: z.uuid(), message: text }).optional(),
        result: parameters
          .transform((result) => {
            // RETURN_MESSAGE is reserved display text, even if a parent authors
            // or prefixes it. Use the UI's value semantics (including Longs), not
            // origin tracking. All other result JSON remains untouched.
            if (result.RETURN_MESSAGE == null) return result;
            const value = result.RETURN_MESSAGE;
            const message = listChildMessage({
              RETURN_MESSAGE: isLongTransfer(value) ? value : safeDisplayValue(value),
            });
            const safe = text.parse(message);
            if (safe !== message) result.RETURN_MESSAGE = safe;
            return result;
          })
          .optional(),
        resultNumbers: executionResultNumbersSchema.optional(),
        outputs: z
          .array(
            z.object({
              id: str,
              name: str,
              mime: z.enum(['application/pdf', 'application/octet-stream']),
              size: num,
              reportFunction: z.object({ id: str, name: text }).optional(),
              warnings: z.array(text).optional(),
            }),
          )
          .optional(),
      })
      .parse(state);
    return { ...envelope, ...(dialog ? { pending: dialog } : {}) };
  } catch (error) {
    if (error instanceof StorageError) throw error;
    if (error instanceof z.ZodError || error instanceof TypeError || error instanceof RangeError)
      throw fail();
    throw error;
  }
}
