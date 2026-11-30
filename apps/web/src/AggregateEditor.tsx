import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  primaryKey,
  autoNumberId,
  detailKeyMapping,
  sourceField,
  nativeBinaryType,
  recordInput,
  applyFormPrompt,
  buttonDefinitions,
  aggregateOperations,
  ownedAggregateWriteResponseSchema,
  type OwnedAggregateApproval,
  type OwnedAggregateWriteResponse,
  recordAutoDetailField,
  definitionButtonKeys,
  screenItemLayout,
  screenItemRows,
  screenColumnGrid,
  type ScreenItemOwner,
  screenSize,
  type AppAggregate,
  type AppRecord,
  type AggregateWrite,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
  type ScreenField,
  type FieldChoiceMap,
  type AggregateDialog,
  type AggregateAdditionInput,
  type AggregateAdditionState,
} from '@xtea/model';
import {
  useApi,
  readResponse,
  errorMessage,
  aggregateFrameHeaders,
  checkpointConflict,
  checkpointRetry,
  workspaceAttemptHeaders,
  type CheckpointConflict,
  type CheckpointRetry,
} from './api';
import { Loading, Modal, Notice } from './components';
import { ExecutionMessage } from './ExecutionMessage';
import { PromptButton } from './FunctionPrompt';
import { ChoiceSelect, useFieldChoices } from './FieldChoices';
import { RecordInput } from './RecordInput';
import { useBinaryReadTracker, type BinaryReadTracker } from './RecordBinaryInput';
import { FieldPresentation, fieldColor } from './FieldPresentation';
import { runtimeKeyDown, RuntimeHelp, useRuntimeScreenFocus } from './runtime-controls';
import { AggregateRowAdditions, type AggregatePromptHandle } from './AggregateRowAdditions';
import './record-controls.css';
import { RuntimeNavigationContext } from './RuntimeNavigationContext';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';

function aggregateConflict(data: unknown, status: number) {
  if (
    status === 409 &&
    data &&
    typeof data === 'object' &&
    'kind' in data &&
    data.kind === 'checkpoint-conflict'
  )
    return checkpointConflict(data);
}

type DraftRow = AggregateWrite['rows'][number] & {
  id: string;
  original?: AppRecord;
  approvedRemoval?: boolean;
};
const rowSelectionKey = (row: DraftRow) =>
  row.key ? JSON.stringify(Object.entries(row.key).sort(([a], [b]) => a.localeCompare(b))) : row.id;
const localValues = (table: ModelTable, record: AppRecord): RecordValues =>
  Object.fromEntries(
    table.fields
      .filter((field) => !field.virtual)
      .map((field) => [field.id, record.values[table.id + '.' + field.id] ?? null]),
  );

export function AggregateEditor({
  id,
  document,
  fn,
  headerKey,
  retained,
  restoreChildId,
  onChildStarting,
  onChildStarted,
  onChildFinished,
  binaryReads: suppliedBinaryReads,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  headerKey: RecordValues;
  /** A detached-child recovery hint is not authority to start a new parent. */
  restoreChildId?: string;
  onChildStarting?: () => void;
  onChildStarted?: () => void;
  onChildFinished?: (message?: string) => void;
  binaryReads?: BinaryReadTracker;
  retained?: {
    dialog: AggregateDialog;
    busy: boolean;
    submit: (input: AggregateWrite, check: boolean) => void;
    delete: (input: AggregateWrite, button: string) => void;
    removeAfterVeto: () => void;
    /** The private borrowed owner validates BD before presenting its approval. */
    remove?: (input: AggregateWrite, rowIndex: number, source?: string) => void;
    output?: (input: AggregateWrite, button: string) => void;
    reload: () => void;
    close: (menu?: boolean) => void;
    addition: (input: AggregateAdditionInput) => Promise<AggregateAdditionState | undefined>;
    prompt: (input: AggregateWrite, source: string, row?: number) => void;
    preview: (
      input: AggregateWrite,
      row: { rowId: string; version: number; values: RecordValues },
      staleDraft: () => AggregateWrite | undefined,
      beginExecution: () => void,
    ) => Promise<AggregateDialog | undefined>;
  };
}) {
  const api = useApi();
  const navigation = useContext(RuntimeNavigationContext);
  const runtimeScope = useContext(RuntimeRenderScopeContext).role === 'runtime';
  const promptRef = useRef<AggregatePromptHandle>(null);
  const localBinaryReads = useBinaryReadTracker();
  const binaryReads = suppliedBinaryReads ?? localBinaryReads;
  const [snapshot, setSnapshot] = useState<AppAggregate | undefined>(retained?.dialog.snapshot);
  const [header, setHeader] = useState<RecordValues>({});
  const [headerBinaryInputs, setHeaderBinaryInputs] = useState<string[]>([]);
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [previewing, setPreviewing] = useState(0);
  const [previewExecuting, setPreviewExecuting] = useState(false);
  const previewExecution = useRef(false);
  const rowPreviews = useRef(new Map<string, number>());
  // A row version alone cannot protect a replaced draft or newer header input.
  const previewGeneration = useRef(0);
  const latestInput = useRef<() => AggregateWrite>(() => input());
  const retainedPreview = useRef(false);
  const [suppressedDialog, setSuppressedDialog] = useState<AggregateDialog>();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [directEnding, setDirectEnding] = useState<string>();
  const [directApproval, setDirectApproval] = useState<OwnedAggregateApproval>();
  const directAttempt = useRef<{
    draft: AggregateWrite;
    check: boolean;
    id: string;
    frameId?: string;
    retry?: CheckpointRetry;
  }>(undefined);
  const [directUncertain, setDirectUncertain] = useState(false);
  const [directConflict, setDirectConflict] = useState<CheckpointConflict>();
  const approvalRecovery = useRef(false);
  const [approvalDelivery, setApprovalDelivery] = useState<{
    frameId: string;
    input: { stepId: string; approvalId: string; revision: string; approve: boolean };
  }>();
  const directRegistered = useRef<string>(undefined);
  const [refresh, setRefresh] = useState(0);
  // Like XF310's active cell row: focusing a definition button keeps the row selection.
  const [activeRow, setActiveRow] = useState<string>();
  const [removal, setRemoval] = useState<{ rowId: string; index: number; button: string }>();
  const removalFocus = useRef<number | undefined>(undefined);
  const retainedRemovalFocus = useRef<{ target: HTMLElement | null; index: number } | undefined>(
    undefined,
  );
  const requestedChoices = useFieldChoices(id, fn.id, refresh, !retained && !adding);
  const choices = retained ? { value: retained.dialog.choices, error: '' } : requestedChoices;
  const root = useRef<HTMLDivElement>(null);
  const headerTable = document.tables.find((item) => item.id === fn.table)!;
  const detail = fn.details[0];
  const supported = retained?.dialog.operations ?? aggregateOperations(document, fn);
  const switched = !retained && snapshot?.directWrite === true && !!snapshot.frameId;
  const injectedDirect = snapshot?.directWrite && !switched;
  const operations = injectedDirect ? { ...supported, add: false } : supported;
  const choicesPending = !retained && requestedChoices.pending;
  const choicesBusy = !choices.value || choicesPending;
  // Missing choices block edits, not read-only recovery. A retry fetches only
  // metadata; intentional snapshot reload keeps its existing discard confirmation.
  const recoveryBusy =
    busy ||
    directUncertain ||
    !!directConflict ||
    !!directApproval ||
    !!retained?.busy ||
    !!previewing ||
    previewExecuting ||
    adding ||
    choicesPending ||
    binaryReads.pending;
  const recoveryBlocked = () => recoveryBusy || previewExecution.current || binaryReads.isPending();
  // A retained prepare can still be invalidated by typing/removal. Once execution
  // starts, or any other operation can replace the draft, keep it locked through
  // the following choice refresh too (including its pre-effect render).
  const draftBusy =
    busy ||
    directUncertain ||
    !!directConflict ||
    !!directApproval ||
    (!!retained?.busy && !previewing) ||
    previewExecuting ||
    adding ||
    !snapshot ||
    choicesBusy;
  const controlBusy = draftBusy || !!retained?.busy || !!previewing;
  const actionBusy = controlBusy || binaryReads.pending;
  const removalBusy = draftBusy || binaryReads.pending;
  const actionsBlocked = () => actionBusy || previewExecution.current || binaryReads.isPending();
  const buttonKeys = retained
    ? definitionButtonKeys(buttonDefinitions(document, fn), 'definition-')
    : {};
  const rememberFocus = useRuntimeScreenFocus(root, fn.id, controlBusy, snapshot?.offerRevision);
  const table = document.tables.find((item) => item.id === detail?.table);
  // Keep component-staged deletes visible; approved native removals stay off the grid.
  const nativeRemoval =
    !retained?.dialog.gridRemovalDraft &&
    !!retained?.dialog.removalApproval &&
    !!retained.remove &&
    !!retained.dialog.buttons?.some(({ action, enabled }) => action === 'REMOVE_ROW' && enabled);
  const approvedRevisions = new Set(retained?.dialog.approvedRemovalRevisions);
  const gridRows = rows.flatMap((row, index) =>
    row.operation === 'delete' &&
    (nativeRemoval || row.approvedRemoval || (row.revision && approvedRevisions.has(row.revision)))
      ? []
      : [{ row, index }],
  );
  const selectedRow = gridRows.find(({ row }) => rowSelectionKey(row) === activeRow)?.row;
  useLayoutEffect(() => {
    if (removal || controlBusy || !root.current) return;
    const requested = retainedRemovalFocus.current;
    if (requested) {
      // The reply initially renders with the previous grid. Restore only once
      // the new snapshot and its row membership have been installed.
      if (retained && snapshot !== retained.dialog.snapshot) return;
      retainedRemovalFocus.current = undefined;
      if (
        requested.target &&
        root.current.contains(requested.target) &&
        !requested.target.matches(':disabled')
      ) {
        requested.target.focus({ preventScroll: true });
        return;
      }
      removalFocus.current = requested.index;
    }
    if (removalFocus.current === undefined) return;
    const sections = [...root.current.querySelectorAll<HTMLElement>('[data-aggregate-row]')];
    const section = sections[Math.min(removalFocus.current, sections.length - 1)];
    removalFocus.current = undefined;
    (
      section?.querySelector<HTMLElement>('[data-row-remove]:not(:disabled)') ??
      section ??
      root.current
    ).focus({ preventScroll: true });
  }, [rows, removal, controlBusy, retained?.dialog.snapshot, snapshot]);
  const route = api.api.projects[':id'].execute[':functionId'].aggregate;
  const previewRoute = route.row;
  const param = { id, functionId: fn.id };
  async function readSnapshot(response: Awaited<ReturnType<typeof route.$post>>) {
    const value = await readResponse(response);
    if (!('header' in value)) throw Error('一括編集の画面を復元できませんでした。');
    return value;
  }
  useLayoutEffect(() => {
    if (!table) return;
    if (retained) {
      if (retainedPreview.current) {
        retainedPreview.current = false;
        return;
      }
      const value = retained.dialog.snapshot;
      previewGeneration.current++;
      rowPreviews.current = new Map(Object.entries(value.previewVersions ?? {}));
      for (const row of value.rowAddition?.added ?? [])
        rowPreviews.current.set(
          row.rowId,
          Math.max(rowPreviews.current.get(row.rowId) ?? 0, row.version),
        );
      setSnapshot(value);
      const draft = retained.dialog.input;
      setHeader({ ...localValues(headerTable, value.header), ...draft?.header });
      const drafts: AggregateWrite['rows'] =
        draft?.rows ??
        value.rows.map((row) => ({
          operation: 'update',
          values: localValues(table, row),
          key: row.key,
          revision: row.revision,
        }));
      setRows(
        drafts.map((row) => {
          const preview = row.rowId ? retained.dialog.previews[row.rowId] : undefined;
          return {
            ...row,
            binaryInputs: undefined,
            id: row.rowId ?? crypto.randomUUID(),
            values: preview ? { ...localValues(table, preview), ...row.values } : row.values,
            original: preview ?? value.rows.find((item) => item.revision === row.revision),
          };
        }),
      );
      setDirty(!!draft);
      return;
    }
    if (directAttempt.current) return;
    let live = true;
    previewGeneration.current++;
    rowPreviews.current.clear();
    setError('');
    setSnapshot(undefined);
    void route
      .$post(
        { param, json: headerKey },
        {
          headers: {
            ...(refresh === 0 && { 'x-xtea-restore': '1' }),
            ...(refresh === 0 && restoreChildId && { 'x-xtea-aggregate-restore': restoreChildId }),
            ...aggregateFrameHeaders(directRegistered.current),
          },
        },
      )
      .then(readSnapshot)
      .then((value) => {
        if (!live) return;
        // The injected switch-OFF adapter has no frame. Its original restore
        // sentinel still prevents a lost registration from falling through.
        directRegistered.current = value.directWrite ? (value.frameId ?? '1') : undefined;
        rowPreviews.current = new Map(Object.entries(value.previewVersions ?? {}));
        for (const row of value.rowAddition?.added ?? [])
          rowPreviews.current.set(
            row.rowId,
            Math.max(rowPreviews.current.get(row.rowId) ?? 0, row.version),
          );
        setSnapshot(value);
        setHeader(localValues(headerTable, value.header));
        setRows(
          value.rows.map((row) => ({
            id: crypto.randomUUID(),
            operation: 'update',
            values: localValues(table, row),
            key: row.key,
            revision: row.revision,
            original: row,
          })),
        );
        if (value.rowAddition?.draft) {
          setHeader(value.rowAddition.draft.header);
          setRows(
            value.rowAddition.draft.rows.map((row) => ({
              ...row,
              id: row.rowId ?? crypto.randomUUID(),
              original:
                row.operation === 'create'
                  ? value.rowAddition?.added?.find((item) => item.rowId === row.rowId)?.offer
                  : value.rows.find((item) => JSON.stringify(item.key) === JSON.stringify(row.key)),
            })),
          );
          setDirty(true);
        } else setDirty(false);
      })
      .catch((error) => {
        if (live) setError(errorMessage(error));
      });
    return () => {
      live = false;
      previewGeneration.current++;
      rowPreviews.current.clear();
    };
  }, [id, fn.id, headerKey, refresh, retained?.dialog, restoreChildId]);
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const navigate = (event: MouseEvent) => {
      // The studio keeps this draft mounted while editing/designing. Its local
      // controls and retaining routes are safe; leaving the project is still guarded.
      const target = event.target instanceof Element ? event.target.closest('a,button') : null;
      // Runtime blob and same-origin attachment downloads retain this draft.
      if (
        target instanceof HTMLAnchorElement &&
        target.hasAttribute('download') &&
        (target.protocol === 'blob:' || target.origin === window.location.origin)
      )
        return;
      if (navigation) {
        if (
          target instanceof HTMLAnchorElement &&
          ['modeler', 'editor', 'run'].some(
            (section) => target.getAttribute('href') === '#/projects/' + id + '/' + section,
          )
        )
          return;
        if (
          (navigation.visible === false || navigation.suspended) &&
          target instanceof HTMLButtonElement &&
          root.current?.closest('.application-studio')?.contains(target)
        )
          return;
      }
      if (
        target &&
        !target
          .closest('dialog')
          ?.querySelector('[data-runtime-prompt], [data-aggregate-removal-approval]') &&
        !target.closest('[data-aggregate-row-add]') &&
        !(runtimeScope && target.closest('[data-runtime-detached-recovery]')) &&
        !root.current?.contains(target) &&
        !window.confirm('保存していない一括編集があります。破棄して移動しますか？')
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', unload);
    window.document.addEventListener('click', navigate, true);
    return () => {
      window.removeEventListener('beforeunload', unload);
      window.document.removeEventListener('click', navigate, true);
    };
  }, [dirty, id, navigation, runtimeScope]);
  if (directEnding) return <Notice>{directEnding}</Notice>;
  if (!table || !detail) return <Notice>一括編集には明細テーブルを1つ定義してください。</Notice>;
  const mapping = detailKeyMapping(headerTable, table, detail);
  const linked = mapping.map((pair) => pair.detail);
  const missingKey = primaryKey(table).filter(
    (key) =>
      !linked.includes(key) &&
      recordAutoDetailField(table) !== key &&
      !detail.columns.some((column) => column.source === table.id + '.' + key && column.visible),
  );
  const addDisabled = actionBusy || !operations.add || rows.length >= 1000 || missingKey.length > 0;
  function input(drafts = rows): AggregateWrite {
    return {
      offerRevision: snapshot!.offerRevision,
      definitionRevision: snapshot!.definitionRevision,
      key: snapshot!.directWrite ? snapshot!.header.key : headerKey,
      revision: snapshot!.revision,
      header: Object.fromEntries(
        Object.entries(header).filter(([key]) =>
          headerTable.fields.some((field) => field.id === key),
        ),
      ),
      ...(headerBinaryInputs.length ? { headerBinaryInputs } : {}),
      rows: drafts.map(({ id: rowId, operation, values, key, revision, binaryInputs }) => ({
        operation,
        values: Object.fromEntries(
          Object.entries(values).filter(([key]) => table!.fields.some((field) => field.id === key)),
        ),
        ...(key ? { key } : {}),
        ...(revision ? { revision } : {}),
        ...(operation === 'create' ? { rowId } : {}),
        ...(binaryInputs?.length ? { binaryInputs } : {}),
      })),
    };
  }
  latestInput.current = () => input();
  async function restoreSwitchedOffer(frameId: string) {
    const offered = await readSnapshot(
      await route.$post(
        { param, json: headerKey },
        { headers: { 'x-xtea-restore': '1', ...aggregateFrameHeaders(frameId) } },
      ),
    );
    if (!offered.directWrite || offered.frameId !== frameId)
      throw Error('一括編集の画面が変更されています。');
    return offered;
  }
  function updateOfferIdentity(offered: AppAggregate) {
    setSnapshot((current) =>
      current?.frameId === offered.frameId && current
        ? { ...current, revision: offered.revision, offerRevision: offered.offerRevision }
        : current,
    );
  }
  function receiveOffer(offered: AppAggregate) {
    const merge = (
      target: ModelTable,
      current: RecordValues,
      next: AppRecord,
      previous?: AppRecord,
    ) => ({
      ...current,
      ...Object.fromEntries(
        Object.entries(localValues(target, next)).filter(
          ([id, value]) =>
            value !== previous?.values[target.id + '.' + id] && value !== current[id],
        ),
      ),
    });
    setSnapshot(offered);
    setHeaderBinaryInputs([]);
    setHeader((current) => merge(headerTable, current, offered.header, snapshot?.header));
    setRows((current) =>
      current.map((row) => {
        const next =
          row.operation === 'create'
            ? offered.previews?.[row.id]
            : offered.rows.find((item) => item.revision === row.revision);
        return next
          ? {
              ...row,
              binaryInputs: undefined,
              original: next,
              values: merge(table!, row.values, next, row.original),
            }
          : { ...row, binaryInputs: undefined };
      }),
    );
  }
  async function receiveDirect(result: OwnedAggregateWriteResponse) {
    switch (result.kind) {
      case 'removal-approval':
        setDirectApproval(result);
        return;
      case 'closed':
        setDirty(false);
        setDirectEnding(
          [
            `一括編集を終了しました（${String(result.result.RETURN_CODE ?? '')}）。`,
            ...result.diagnostics,
          ].join(' '),
        );
        return;
      case 'checkpoint-conflict':
        setDirectEnding(result.message);
        return;
      case 'updated':
        setDirty(false);
        setDirectEnding('見出しと明細をまとめて保存しました。');
        return;
      case 'removal-reviewed': {
        const offered = await readSnapshot(
          await route.$post(
            { param, json: headerKey },
            {
              headers: {
                'x-xtea-restore': '1',
                ...aggregateFrameHeaders(directRegistered.current),
              },
            },
          ),
        );
        if (!offered.directWrite || offered.offerRevision !== result.input.offerRevision)
          throw Error('一括編集の版が変更されています。');
        setSnapshot(offered);
        setHeader({ ...localValues(headerTable, offered.header), ...result.input.header });
        setHeaderBinaryInputs([]);
        setRows(
          result.input.rows.map((row) => {
            const original = offered.rows.find((item) => item.revision === row.revision);
            return {
              ...row,
              id: crypto.randomUUID(),
              original,
              binaryInputs: undefined,
              approvedRemoval: row.operation === 'delete',
              values: { ...(original && localValues(table!, original)), ...row.values },
            };
          }),
        );
        setMessage(result.message);
        return;
      }
    }
  }
  async function closeDirect() {
    if (!snapshot?.frameId || busy || directUncertain || directApproval) return;
    if (dirty && !window.confirm('保存していない一括編集を終了しますか？')) return;
    setBusy(true);
    setError('');
    try {
      await readResponse(
        await route.close.$post(
          { param },
          {
            headers: aggregateFrameHeaders(snapshot.frameId),
          },
        ),
      );
      directAttempt.current = undefined;
      setDirty(false);
      setDirectEnding('一括編集を終了しました。');
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  async function answerDirect(approve: boolean) {
    if (!directApproval || busy) return;
    const { stepId, approvalId, revision } = directApproval;
    const pending =
      approvalDelivery ??
      (snapshot?.frameId
        ? { frameId: snapshot.frameId, input: { stepId, approvalId, revision, approve } }
        : undefined);
    if (pending && pending.input.stepId !== stepId) return;
    setBusy(true);
    setError('');
    try {
      const response = await route.check.approval.$post(
        { param, json: pending?.input ?? { stepId, approvalId, revision, approve } },
        { headers: aggregateFrameHeaders(pending?.frameId) },
      );
      const data: unknown = await response.json();
      const conflict = aggregateConflict(data, response.status);
      if (conflict) {
        setApprovalDelivery(undefined);
        setDirectApproval(undefined);
        setDirectConflict(conflict);
        return;
      }
      if (
        !response.ok &&
        response.status < 500 &&
        typeof data === 'object' &&
        data !== null &&
        'error' in data &&
        typeof data.error === 'string'
      ) {
        setError(data.error);
        return;
      }
      const result = ownedAggregateWriteResponseSchema.parse(data);
      if (
        result.kind === 'checked' ||
        result.kind === 'updated' ||
        (result.kind === 'checkpoint-conflict' ? response.status !== 409 : !response.ok)
      )
        throw Error('明細削除の応答が一致しません。');
      await receiveDirect(result);
      setApprovalDelivery(undefined);
      if (result.kind !== 'removal-approval') setDirectApproval(undefined);
      if (result.kind !== 'removal-approval') directAttempt.current = undefined;
    } catch (error) {
      if (pending) setApprovalDelivery(pending);
      else {
        // The injected legacy adapter recovers the original CHECK.
        setDirectApproval(undefined);
        approvalRecovery.current = true;
        setDirectUncertain(true);
      }
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function save(check = false, recovery?: 'delivery' | 'checkpoint') {
    if (
      !snapshot ||
      busy ||
      (recovery ? !directAttempt.current : actionsBlocked()) ||
      !(check ? operations.check : operations.save)
    )
      return;
    if (retained) {
      retained.submit(input(), check);
      setHeaderBinaryInputs([]);
      setRows((current) => current.map((row) => ({ ...row, binaryInputs: undefined })));
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (snapshot.directWrite) {
        const attempt = (directAttempt.current ??= {
          draft: input(),
          check,
          id: crypto.randomUUID(),
          frameId: snapshot.frameId,
        });
        if (attempt.frameId !== snapshot.frameId) return;
        if (recovery === 'checkpoint' && directConflict)
          attempt.retry ??= checkpointRetry(directConflict);
        const headers = {
          ...aggregateFrameHeaders(attempt.frameId),
          ...workspaceAttemptHeaders('Aggregate', attempt.id, attempt.retry),
          ...(approvalRecovery.current && !attempt.frameId && { 'x-xtea-aggregate-recover': '1' }),
        };
        const request = { param, json: attempt.draft };
        const response = await (attempt.check
          ? route.check.$post(request, { headers })
          : route.$put(request, { headers }));
        const data: unknown = await response.json();
        const conflict = aggregateConflict(data, response.status);
        if (conflict) {
          attempt.retry = undefined;
          setDirectConflict(conflict);
          setDirectUncertain(false);
          approvalRecovery.current = false;
          return;
        }
        if (
          response.status < 500 &&
          !response.ok &&
          typeof data === 'object' &&
          data !== null &&
          'error' in data &&
          typeof data.error === 'string'
        ) {
          if (recovery && directConflict) {
            attempt.retry = undefined;
            setDirectUncertain(false);
          } else if (!approvalRecovery.current) {
            directAttempt.current = undefined;
            setDirectUncertain(false);
          }
          setError(data.error);
          return;
        }
        const result = ownedAggregateWriteResponseSchema.parse(data);
        if (
          result.kind === 'checkpoint-conflict'
            ? response.status !== 409
            : !response.ok ||
              (result.kind !== 'closed' &&
                result.kind !== (attempt.check ? 'checked' : 'updated') &&
                !(
                  attempt.check &&
                  (result.kind === 'removal-approval' || result.kind === 'removal-reviewed')
                ))
        )
          throw Error('一括編集の応答が一致しません。');
        setDirectConflict(undefined);
        if (result.kind !== 'checked') {
          await receiveDirect(result);
          if (result.kind !== 'removal-approval') directAttempt.current = undefined;
          approvalRecovery.current = false;
          setDirectUncertain(false);
          return;
        }
      } else {
        const request = { param, json: input() };
        await readResponse(await (check ? route.check.$post(request) : route.$put(request)));
      }
      if (check) {
        receiveOffer(
          await readSnapshot(
            await route.$post(
              { param, json: headerKey },
              {
                headers: {
                  'x-xtea-restore': '1',
                  ...aggregateFrameHeaders(directRegistered.current),
                },
              },
            ),
          ),
        );
        directAttempt.current = undefined;
        setDirectUncertain(false);
        setMessage('入力内容を確認しました。まだ保存していません。');
      } else {
        setDirty(false);
        setMessage('見出しと明細をまとめて保存しました。');
        setRefresh((value) => value + 1);
      }
    } catch (error) {
      setError(errorMessage(error));
      if (snapshot.directWrite) {
        setDirectUncertain(!!directAttempt.current);
        return;
      }
      // The original offer remains immutable; rechecked diagnostics come from the held VM.
      try {
        const updated = await readSnapshot(
          await route.$post({ param, json: headerKey }, { headers: { 'x-xtea-restore': '1' } }),
        );
        receiveOffer(updated);
      } catch {
        /* Keep the user's input and the original save error. */
      }
    } finally {
      setBusy(false);
    }
  }
  async function previewRow(
    rowId: string,
    values: RecordValues,
    drafts = rows,
    headerInput = header,
  ) {
    if (!snapshot || !operations.add || actionsBlocked()) return;
    const version = (rowPreviews.current.get(rowId) ?? 0) + 1;
    rowPreviews.current.set(rowId, version);
    const generation = previewGeneration.current;
    const current = () =>
      rowPreviews.current.get(rowId) === version && previewGeneration.current === generation;
    if (retained) {
      retainedPreview.current = true;
      setPreviewing((count) => count + 1);
      try {
        const dialog = await retained.preview(
          {
            ...input(drafts.map((row) => (row.id === rowId ? { ...row, values } : row))),
            header: headerInput,
          },
          { rowId, version, values },
          () => (current() ? undefined : latestInput.current()),
          () => {
            previewExecution.current = true;
            setPreviewExecuting(true);
          },
        );
        if (dialog) {
          if (current()) {
            receiveOffer(dialog.snapshot);
            setSuppressedDialog(undefined);
          } else {
            // The exact stale intent was cancelled before any scripts ran.
            // Its static baseline offer may recover a first row's identity, but
            // there are no obsolete calculations or hidden VM state to rewind.
            setSnapshot(dialog.snapshot);
            // Reattach recovered row offers (including a first-preview baseline)
            // without replacing input typed while either HTTP reply was pending.
            setRows((current) =>
              current.map((row) => {
                const original =
                  row.operation === 'create'
                    ? dialog.previews[row.id]
                    : dialog.snapshot.rows.find((item) => item.revision === row.revision);
                return { ...row, original };
              }),
            );
            setSuppressedDialog(dialog);
          }
        } else retainedPreview.current = false;
      } finally {
        previewExecution.current = false;
        setPreviewExecuting(false);
        setPreviewing((count) => count - 1);
      }
      return;
    }

    // Compatibility editors execute immediately rather than owning common
    // intent/reply steps. Hold their draft for the entire acknowledged turn too.
    previewExecution.current = true;
    setPreviewExecuting(true);
    setPreviewing((count) => count + 1);
    try {
      const offer = await readResponse(
        await previewRoute.$post(
          {
            param,
            json: {
              key: snapshot.frameId ? snapshot.header.key : headerKey,
              revision: snapshot.revision,
              rowId,
              version,
              values,
              header: headerInput,
              offerRevision: snapshot.offerRevision,
              rows: input(drafts).rows,
            },
          },
          { headers: aggregateFrameHeaders(switched ? snapshot.frameId : undefined) },
        ),
      );
      if (!current()) return;
      if ('execution' in offer) throw Error('保持された実行画面で明細操作を続けてください。');
      if (switched && snapshot.frameId) {
        const refreshed = await restoreSwitchedOffer(snapshot.frameId);
        if (!current()) return;
        updateOfferIdentity(refreshed);
      }
      if (offer.headerOffer) {
        setHeader(localValues(headerTable, offer.headerOffer));
        setSnapshot((previous) =>
          previous
            ? {
                ...previous,
                header: offer.headerOffer,
              }
            : previous,
        );
      }
      setRows((current) =>
        current.map((row) =>
          row.id === rowId
            ? { ...row, original: offer, values: { ...row.values, ...localValues(table!, offer) } }
            : row,
        ),
      );
    } catch (error) {
      if (current()) setError(errorMessage(error));
    } finally {
      previewExecution.current = false;
      setPreviewExecuting(false);
      setPreviewing((count) => count - 1);
    }
  }
  /** The ordinary editor stages a draft. A separately registered private
   * removal presenter can validate a row before asking for approval. */
  function toggleRemoval(row: DraftRow, index: number) {
    if (removalBusy || previewExecution.current || binaryReads.isPending() || !operations.remove)
      return;
    if (retained?.dialog.closingAfterDeleteVeto) {
      retained.removeAfterVeto();
      return;
    }
    if (
      retained?.remove &&
      !retained.dialog.gridRemovalDraft &&
      row.operation !== 'create' &&
      row.operation !== 'delete'
    ) {
      retainedRemovalFocus.current = { target: documentActiveElement(), index };
      retained.remove(input(), index);
      return;
    }
    previewGeneration.current++;
    rowPreviews.current.delete(row.id);
    setRows((current) =>
      row.operation === 'create'
        ? current.filter((item) => item.id !== row.id)
        : current.map((item) =>
            item.id === row.id
              ? { ...item, operation: row.operation === 'delete' ? 'update' : 'delete' }
              : item,
          ),
    );
    setActiveRow(row.operation === 'create' ? undefined : rowSelectionKey(row));
    removalFocus.current = index;
    setDirty(true);
    setMessage('');
  }
  function requestRemoval(button: string) {
    if (
      actionsBlocked() ||
      !operations.remove ||
      !selectedRow ||
      selectedRow.operation === 'delete'
    )
      return;
    if (retained?.dialog.closingAfterDeleteVeto) {
      retained.removeAfterVeto();
      return;
    }
    const index = rows.indexOf(selectedRow);
    if (retained?.remove) {
      retainedRemovalFocus.current = { target: documentActiveElement(), index };
      retained.remove(input(), index, button);
    } else setRemoval({ rowId: selectedRow.id, index, button });
  }
  function documentActiveElement() {
    const active = root.current?.ownerDocument.activeElement;
    return active instanceof HTMLElement ? active : null;
  }
  function cancelRemoval() {
    setRemoval(undefined);
    setMessage('明細行の削除を取り消しました。');
  }
  function add() {
    if (!snapshot || addDisabled || actionsBlocked()) return;
    const values = Object.fromEntries(
      mapping.map((pair) => [
        pair.detail,
        snapshot.header.values[headerTable.id + '.' + pair.header] ?? null,
      ]),
    );
    const rowId = crypto.randomUUID();
    const drafts: DraftRow[] = [...rows, { id: rowId, operation: 'create', values }];
    if (retained?.dialog.closingAfterDeleteVeto) {
      void previewRow(rowId, values, drafts);
      return;
    }
    setRows(drafts);
    void previewRow(rowId, values, drafts);
    setDirty(true);
    setMessage('');
  }
  return (
    <div
      ref={root}
      className="aggregate-editor"
      style={{
        maxWidth: screenSize(fn).width ? `min(100%, ${screenSize(fn).width}px)` : undefined,
        maxHeight: screenSize(fn).height ? `min(85vh, ${screenSize(fn).height}px)` : undefined,
        overflow: screenSize(fn).height ? 'auto' : undefined,
      }}
      tabIndex={-1}
      onFocusCapture={(event) => {
        if (!removal) rememberFocus(event);
      }}
      onKeyDown={(event) => {
        // React portals bubble through this owner without belonging to its DOM screen.
        // Even ignored-input default suppression must not cancel a child form's Enter.
        if (!event.currentTarget.contains(event.target as Node)) return;
        runtimeKeyDown(
          event,
          {
            ...buttonKeys,
            ...(retained ? { Escape: 'runtime-menu' } : {}),
            ...(event.target instanceof HTMLInputElement ? { Enter: 'check' } : {}),
          },
          controlBusy,
        );
        // Input Enter means CHECK, never implicit form SAVE (also for ignored keys).
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
          event.preventDefault();
      }}
    >
      <RuntimeHelp />
      {directApproval && (
        <Modal
          key={directApproval.stepId}
          title="明細行削除の確認"
          busy={busy || !!approvalDelivery}
          onClose={() => {
            if (!approvalDelivery) void answerDirect(false);
          }}
        >
          <p>明細行 {directApproval.rowNumber} を保存前の明細から削除しますか？</p>
          {error && <Notice>{error}</Notice>}
          <div className="dialog-actions" data-aggregate-removal-approval>
            {approvalDelivery ? (
              <button
                className="button secondary"
                type="button"
                disabled={busy}
                onClick={() => void answerDirect(approvalDelivery.input.approve)}
              >
                明細削除の回答を再送
              </button>
            ) : (
              <>
                <button
                  className="button danger"
                  type="button"
                  disabled={busy}
                  onClick={() => void answerDirect(true)}
                >
                  行を削除する
                </button>
                <button
                  className="button secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => void answerDirect(false)}
                >
                  削除しない
                </button>
              </>
            )}
          </div>
        </Modal>
      )}
      {removal && (
        <Modal title="明細行削除の確認" onClose={cancelRemoval} busy={controlBusy}>
          <p>明細行 {removal.index + 1} を保存前の明細から削除しますか？</p>
          <p className="muted">確定前に入力確認・保存で削除ルールを検査します。</p>
          <div className="dialog-actions">
            <button
              type="button"
              className="button danger"
              disabled={actionBusy}
              onClick={() => {
                if (actionsBlocked()) return;
                const row = rows.find((row) => row.id === removal.rowId);
                const button = retained?.dialog.buttons?.find(
                  (button) => button.id === removal.button,
                );
                if (row && button?.enabled && button.action === 'REMOVE_ROW')
                  toggleRemoval(row, rows.indexOf(row));
                setRemoval(undefined);
              }}
            >
              行を削除する
            </button>
            <button
              type="button"
              className="button secondary"
              disabled={controlBusy}
              onClick={cancelRemoval}
            >
              削除しない
            </button>
          </div>
        </Modal>
      )}
      {retained && (
        <div className="definition-tools" aria-label="XF310定義操作">
          <button
            type="button"
            className="button secondary"
            data-function-button="runtime-exit"
            disabled={controlBusy}
            onClick={() => {
              binaryReads.cancel();
              retained.close();
            }}
          >
            画面を閉じる
          </button>
          <button
            type="button"
            hidden
            data-function-button="runtime-menu"
            disabled={controlBusy}
            onClick={() => {
              binaryReads.cancel();
              retained.close(true);
            }}
          >
            メニューに戻る
          </button>
          {retained.dialog.buttons
            ?.filter(
              (button) =>
                !button.action.startsWith('CALL_TO_ADD') &&
                !(button.action === 'ADD_SELECTED' && fn.addRowList),
            )
            .map((button) => (
              <span key={button.id}>
                <button
                  type="button"
                  className="button secondary"
                  data-function-button={'definition-' + button.id}
                  aria-label={button.caption + '（定義操作）'}
                  aria-keyshortcuts={
                    Object.entries(buttonKeys)
                      .filter(([, id]) => id === 'definition-' + button.id)
                      .map(([key]) => key)
                      .join(' ') || undefined
                  }
                  disabled={
                    controlBusy ||
                    (binaryReads.pending && button.action !== 'EXIT') ||
                    !button.enabled ||
                    (button.action === 'ADD_ROW' &&
                      (!operations.add || rows.length >= 1000 || missingKey.length > 0)) ||
                    (button.action === 'REMOVE_ROW' &&
                      (!operations.remove || !selectedRow || selectedRow.operation === 'delete'))
                  }
                  title={button.reason}
                  onClick={() => {
                    if (controlBusy || (button.action !== 'EXIT' && actionsBlocked())) return;
                    if (button.action === 'UPDATE') void save();
                    else if (button.action === 'CHECK') void save(true);
                    else if (button.action === 'ADD_ROW') add();
                    else if (button.action === 'REMOVE_ROW') requestRemoval(button.id);
                    else if (button.action === 'DELETE') retained.delete(input(), button.id);
                    else if (button.action === 'OUTPUT') retained.output?.(input(), button.id);
                    else if (button.action === 'EXIT') {
                      binaryReads.cancel();
                      retained.close();
                    }
                  }}
                >
                  {button.caption}
                  {!button.enabled && button.reason?.includes('未実装') ? '（未対応）' : ''}
                </button>
                {button.reason && <small>{button.reason}</small>}
              </span>
            ))}
        </div>
      )}
      {!retained && !!fn.buttons.length && (
        <div className="definition-tools" aria-label="未対応のXF310定義操作">
          {buttonDefinitions(document, fn)
            .filter(
              (button) =>
                !['UPDATE', 'CHECK', 'ADD_ROW', 'REMOVE_ROW', 'EXIT'].includes(button.action) &&
                !button.action.startsWith('CALL_TO_ADD') &&
                !(button.action === 'ADD_SELECTED' && fn.addRowList),
            )
            .map((button, index) => (
              <button
                key={index}
                type="button"
                className="button secondary small"
                disabled
                title={
                  (/^(ADD_ROW|ADD_SELECTED|CALL_TO_ADD)/.test(button.action)
                    ? 'R21'
                    : button.action === 'DELETE'
                      ? 'R22'
                      : 'R20') + ': XF310保持実行フレームの定義操作・サーバー検査は未実装です。'
                }
              >
                {button.caption || button.action}（未対応）
              </button>
            ))}
        </div>
      )}
      {retained?.dialog.message &&
        retained.dialog !== suppressedDialog &&
        !retained.dialog.snapshot.rowAddition?.offerId && (
          <ExecutionMessage dialog={retained.dialog} fallback="error" />
        )}
      {injectedDirect ? (
        <p className="muted">
          この同期編集では行追加・プロンプト操作は未対応です。行の削除は入力確認で承認します。
        </p>
      ) : (
        <AggregateRowAdditions
          promptRef={!retained && (runtimeScope || switched) ? promptRef : undefined}
          id={id}
          document={document}
          fn={fn}
          snapshot={snapshot}
          headerKey={headerKey}
          draft={{
            header,
            rows: rows.map(({ id: rowId, operation, values, key, revision }) => ({
              operation,
              values,
              ...(key ? { key } : {}),
              ...(revision ? { revision } : {}),
              ...(operation === 'create' ? { rowId } : {}),
            })),
          }}
          disabled={actionBusy}
          retainedRequest={retained?.addition}
          buttons={retained?.dialog.buttons}
          buttonKeys={buttonKeys}
          onPending={setAdding}
          onChildStarting={onChildStarting}
          onChildStarted={onChildStarted}
          onChildFinished={onChildFinished}
          onOfferAdvance={
            switched && snapshot?.frameId
              ? async () => {
                  updateOfferIdentity(await restoreSwitchedOffer(snapshot.frameId!));
                }
              : undefined
          }
          onChildRecover={
            retained
              ? undefined
              : async () => {
                  const restored = await readSnapshot(
                    await route.$post(
                      { param, json: headerKey },
                      {
                        headers: {
                          'x-xtea-restore': '1',
                          ...aggregateFrameHeaders(switched ? snapshot?.frameId : undefined),
                        },
                      },
                    ),
                  );
                  if (switched && restored.frameId !== snapshot?.frameId)
                    throw Error('一括編集の画面が変更されています。');
                  receiveOffer(restored);
                  return restored.rowAddition ?? {};
                }
          }
          onApply={(state) => {
            if (!state.draft) return;
            previewGeneration.current++;
            for (const row of state.added ?? [])
              rowPreviews.current.set(
                row.rowId,
                Math.max(rowPreviews.current.get(row.rowId) ?? 0, row.version),
              );
            if (state.headerOffer || state.detailOffers || state.previews)
              setSnapshot((previous) =>
                previous
                  ? {
                      ...previous,
                      header: state.headerOffer ?? previous.header,
                      rows: state.detailOffers ?? previous.rows,
                      previews: { ...previous.previews, ...state.previews },
                    }
                  : previous,
              );
            setHeader(state.draft.header);
            setRows(
              state.draft.rows.map((row) => ({
                ...row,
                id: row.rowId ?? crypto.randomUUID(),
                original:
                  row.operation === 'create'
                    ? (state.previews?.[row.rowId!] ??
                      state.added?.find((item) => item.rowId === row.rowId)?.offer ??
                      rows.find((item) => item.id === row.rowId)?.original)
                    : (state.detailOffers ?? snapshot?.rows)?.find(
                        (item) => JSON.stringify(item.key) === JSON.stringify(row.key),
                      ),
              })),
            );
            setDirty(true);
            setMessage('保存前の明細に追加しました。');
          }}
        />
      )}
      {error && <Notice>{error}</Notice>}
      {snapshot?.directWrite && snapshot.frameId && (
        <button
          className="button secondary"
          type="button"
          disabled={busy || directUncertain || !!directApproval}
          onClick={() => void closeDirect()}
        >
          一括編集を終了
        </button>
      )}
      {directConflict && (
        <Notice>
          {directConflict.message}{' '}
          <button
            type="button"
            className="button secondary"
            disabled={busy || directUncertain || !directAttempt.current}
            onClick={() => void save(directAttempt.current?.check, 'checkpoint')}
          >
            保存の再試行を要求
          </button>
        </Notice>
      )}
      {directUncertain && (
        <button
          type="button"
          className="button secondary"
          disabled={busy}
          onClick={() => void save(directAttempt.current?.check, 'delivery')}
        >
          同じ操作の結果を確認
        </button>
      )}
      {choices.error && !adding && (
        <Notice>
          <p>{choices.error}</p>
          {!retained && (
            <>
              <p>入力内容は保持しています。候補の読み込みを再試行してください。</p>
              <button
                className="button secondary"
                type="button"
                disabled={recoveryBusy}
                onClick={() => {
                  if (!recoveryBlocked()) requestedChoices.retry();
                }}
              >
                候補の読み込みを再試行
              </button>
            </>
          )}
        </Notice>
      )}
      {message && (
        <p className="success-notice" role="status">
          {message}
        </p>
      )}
      {!snapshot && !error && <Loading />}
      {snapshot && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={draftBusy} className="aggregate-fieldset">
            <div className="aggregate-heading">
              <h3>{headerTable.name}</h3>
              {dirty && <span className="pill neutral">未保存</span>}
            </div>
            <div className="aggregate-header form-fields">
              <Fields
                choices={choices.value?.header}
                callerFunctionId={fn.id}
                id={id}
                document={document}
                table={headerTable}
                fields={fn.fields}
                values={header}
                original={snapshot.header}
                promptDisabled={actionBusy || injectedDirect}
                onPrompt={
                  retained
                    ? (source) => retained.prompt(input(), source)
                    : switched || (runtimeScope && snapshot.frameId)
                      ? (source) => promptRef.current?.invoke(source)
                      : undefined
                }
                locked={[...primaryKey(headerTable), ...mapping.map((pair) => pair.header)]}
                binaryReads={binaryReads}
                onChange={(update, binaryField) => {
                  if (draftBusy || previewExecution.current) return;
                  previewGeneration.current++;
                  if (binaryField)
                    setHeaderBinaryInputs((current) => [...new Set([...current, binaryField])]);
                  setHeader(update);
                  // BC refresh is explicit on both common and compatibility editors;
                  // typing alone never suspends or speculatively executes the VM.
                  setDirty(true);
                  setMessage('');
                }}
              />
            </div>
            <div className="aggregate-heading">
              <h3>
                {detail.name || table.name}{' '}
                <small>{rows.filter((row) => row.operation !== 'delete').length}行</small>
              </h3>
              <button
                className="button secondary small"
                type="button"
                disabled={addDisabled}
                title={
                  missingKey.length
                    ? '未対応の行番号自動設定があります: ' + missingKey.join(', ')
                    : undefined
                }
                onClick={add}
              >
                行を追加
              </button>
            </div>
            {missingKey.length > 0 && (
              <p className="runtime-scope-note">
                この定義の行番号自動設定は未実装のため、行追加はできません。
              </p>
            )}
            {fn.attributes.AddRowListTable && !fn.addRowList && (
              <p className="runtime-scope-note">
                別テーブルからの候補一覧による行追加は未実装です。
              </p>
            )}
            <div className="aggregate-rows">
              {gridRows.map(({ row, index }, visibleIndex) => (
                <section
                  key={retained ? rowSelectionKey(row) : row.id}
                  aria-label={'明細行 ' + (visibleIndex + 1)}
                  data-aggregate-row
                  tabIndex={0}
                  aria-current={activeRow === rowSelectionKey(row) ? 'true' : undefined}
                  onFocusCapture={(event) => {
                    if (!controlBusy && event.currentTarget.contains(event.target as Node))
                      setActiveRow(rowSelectionKey(row));
                  }}
                  onPointerDown={() => {
                    if (!controlBusy) setActiveRow(rowSelectionKey(row));
                  }}
                  className={
                    'aggregate-row ' + (row.operation === 'delete' ? 'pending-delete' : '')
                  }
                >
                  <div className="aggregate-heading">
                    <strong>
                      行 {visibleIndex + 1}
                      {row.operation === 'create'
                        ? '・追加'
                        : row.operation === 'delete'
                          ? '・削除予定'
                          : ''}
                    </strong>
                    <button
                      type="button"
                      className="text-button danger"
                      data-row-remove
                      aria-invalid={
                        row.operation === 'delete' &&
                        Object.values(row.original?.fieldStates ?? {}).some(
                          (state) => state.invalid,
                        )
                          ? true
                          : undefined
                      }
                      disabled={!operations.remove || removalBusy}
                      onClick={() => toggleRemoval(row, index)}
                    >
                      {row.operation === 'delete' ? '削除を取り消す' : '行を削除'}
                    </button>
                  </div>
                  {row.operation === 'create' && (
                    <button
                      type="button"
                      className="text-button"
                      disabled={!operations.add || actionBusy}
                      onClick={() => void previewRow(row.id, row.values)}
                    >
                      行の初期値・候補を確認
                    </button>
                  )}
                  {row.operation !== 'delete' && (
                    <div className="aggregate-row-fields form-fields" style={{ overflow: 'auto' }}>
                      <Fields
                        choices={choices.value?.details[detail.id]}
                        callerFunctionId={fn.id}
                        id={id}
                        document={document}
                        table={table!}
                        fields={detail.columns}
                        owner="columns"
                        values={row.values}
                        original={row.original}
                        promptDisabled={actionBusy || injectedDirect}
                        newRow={row.operation === 'create'}
                        onPrompt={
                          retained
                            ? (source) => retained.prompt(input(), source, index)
                            : switched || (runtimeScope && snapshot.frameId)
                              ? (source) => promptRef.current?.invoke(source, index)
                              : undefined
                        }
                        pending={
                          row.operation === 'create' &&
                          !row.original &&
                          (previewing > 0 || !!retained?.busy)
                        }
                        locked={
                          row.operation === 'create'
                            ? [
                                ...linked,
                                ...(recordAutoDetailField(table!)
                                  ? [recordAutoDetailField(table!)!]
                                  : []),
                              ]
                            : [...linked, ...primaryKey(table!)]
                        }
                        binaryReads={binaryReads}
                        onChange={(update, binaryField) => {
                          if (draftBusy || previewExecution.current) return;
                          setRows((current) =>
                            current.map((item) =>
                              item.id === row.id
                                ? {
                                    ...item,
                                    values: update(item.values),
                                    ...(binaryField
                                      ? {
                                          binaryInputs: [
                                            ...new Set([...(item.binaryInputs ?? []), binaryField]),
                                          ],
                                        }
                                      : {}),
                                  }
                                : item,
                            ),
                          );
                          previewGeneration.current++;
                          // BC runs on add, explicit refresh, CHECK and SAVE, not per keystroke.
                          setDirty(true);
                          setMessage('');
                        }}
                      />
                    </div>
                  )}
                </section>
              ))}
            </div>
            {!rows.length && (
              <p className="muted">明細はありません。「行を追加」から登録できます。</p>
            )}
          </fieldset>
          <div className="aggregate-actions">
            <p>見出しと明細を一度に保存します。</p>
            <button
              className="button secondary"
              type="button"
              disabled={!operations.check || actionBusy}
              onClick={() => void save(true)}
              data-function-button="check"
            >
              入力を確認
            </button>
            <button
              className="button secondary"
              type="button"
              disabled={recoveryBusy}
              onClick={() => {
                if (recoveryBlocked()) return;
                if (!dirty || window.confirm('入力を破棄して最新版を読み込みますか？')) {
                  setDirty(false);
                  if (retained) retained.reload();
                  else setRefresh((value) => value + 1);
                }
              }}
            >
              最新版を読み込む
            </button>
            <button className="button primary" disabled={!operations.save || !dirty || actionBusy}>
              {busy ? '保存中…' : 'まとめて保存'}
            </button>
          </div>
          {!retained &&
            fn.buttons
              .filter(
                (button) =>
                  !['UPDATE', 'CHECK', 'ADD_ROW', 'ADD_SELECTED', 'REMOVE_ROW', 'EXIT'].includes(
                    button.action,
                  ) && !button.action.startsWith('CALL_TO_ADD'),
              )
              .map((button, index) => (
                <button
                  className="button secondary small"
                  type="button"
                  key={index}
                  disabled
                  title={'未対応: ' + button.action}
                >
                  {button.caption}（未対応）
                </button>
              ))}
        </form>
      )}
    </div>
  );
}

function Fields({
  callerFunctionId,
  id,
  document,
  table,
  fields,
  owner = 'fields',
  values,
  original,
  newRow = false,
  pending = false,
  promptDisabled = false,
  locked,
  onChange,
  choices,
  onPrompt,
  binaryReads,
}: {
  callerFunctionId: string;
  id: string;
  document: ModelDocument;
  table: ModelTable;
  fields: ScreenField[];
  owner?: ScreenItemOwner;
  values: RecordValues;
  original?: AppRecord;
  newRow?: boolean;
  pending?: boolean;
  promptDisabled?: boolean;
  locked: string[];
  onChange: (update: (values: RecordValues) => RecordValues, binaryField?: string) => void;
  binaryReads: BinaryReadTracker;
  choices?: FieldChoiceMap;
  onPrompt?: (source: string) => void;
}) {
  const grid = owner === 'columns' ? screenColumnGrid(document, table.id, fields) : undefined;
  return screenItemRows(fields, owner).map((row, rowIndex) => (
    <div
      className="record-row"
      style={{
        gridColumn: '1 / -1',
        ...(grid
          ? {
              display: 'grid',
              width: 'max-content',
              gridTemplateColumns: grid.tracks,
              gridTemplateRows: `repeat(${grid.rows}, minmax(2.5rem, auto))`,
              gap: 0,
            }
          : {}),
      }}
      key={rowIndex}
    >
      {row.map((item, index) => {
        const resolved = sourceField(document, table, item.source);
        if (!resolved) return <Notice key={index}>項目がありません: {item.source}</Notice>;
        const { field } = resolved;
        const local = !resolved.reference && resolved.table.id === table.id;
        const companion = field.type === 'BYTEA' ? field.attributes.ByteaTypeField : undefined;
        const companionSource = companion
          ? (resolved.reference
              ? resolved.reference.alias || resolved.reference.target
              : table.id) +
            '.' +
            companion
          : undefined;
        const writableCompanion =
          local && companion && table.fields.some((item) => item.id === companion)
            ? companion
            : undefined;
        const presentedValue =
          (local && Object.hasOwn(values, field.id)
            ? values[field.id]
            : Object.hasOwn(values, item.source)
              ? values[item.source]
              : original?.values[item.source]) ?? null;
        const state = original?.fieldStates?.[item.source];
        const dynamic = !state?.valueList?.length
          ? undefined
          : {
              kind: 'values' as const,
              items: state.valueList.map((value) => ({
                value: field.type === 'CHAR' ? value.trimEnd() : value,
                label: value,
              })),
            };
        const available = dynamic ?? choices?.[item.source];
        const disabled =
          pending ||
          (state != null &&
            (!state.enabled ||
              (!state.editable && !(newRow && local && primaryKey(table).includes(field.id))))) ||
          (!original?.revision && !!autoNumberId(field)) ||
          !local ||
          field.virtual ||
          locked.includes(field.id) ||
          /(?:^|,)(?:NO_EDIT|NON_EDITABLE)(?:,|$)/.test(item.options);
        const layout = screenItemLayout(document, table.id, item, owner);
        const caption = layout.caption;
        const common = {
          'aria-label': caption,
          value:
            (local ? values[field.id] : (values[item.source] ?? original?.values[item.source])) ??
            '',
          disabled,
          'aria-invalid': !!state?.invalid,
          style: { color: fieldColor(state?.color) },
          'data-field-color': state?.color && state.color !== 'black' ? '' : undefined,
          placeholder: !original?.revision && autoNumberId(field) ? '保存時に採番' : undefined,
          required: !field.nullable && !disabled,
          onChange: (event: { target: { value: string } }) => {
            const value = event.target.value || (field.nullable ? null : '');
            onChange((current) => ({ ...current, [field.id]: value }));
          },
        };
        return (
          <label
            key={index}
            className={`record-field ${layout.horizontal ? 'horizontal' : ''}`}
            style={{
              ...grid?.cells[index],
              width: grid ? '100%' : layout.width,
              maxWidth: !grid && layout.width ? `min(100%, ${layout.width}px)` : undefined,
              marginInlineStart: layout.horizontal ? layout.margin : undefined,
              marginTop: !layout.horizontal ? layout.margin : undefined,
            }}
          >
            <span
              className={layout.noCaption ? 'sr-only' : undefined}
              style={{ maxWidth: layout.captionWidth }}
            >
              {caption}
            </span>
            {!field.nullable && !disabled && <span className="required">必須</span>}
            {available ? (
              <ChoiceSelect
                {...common}
                choices={available}
                value={
                  local ? values[field.id] : (values[item.source] ?? original?.values[item.source])
                }
                onChange={(value) => onChange((current) => ({ ...current, [field.id]: value }))}
              />
            ) : nativeBinaryType(field.type) || recordInput(field, item).kind === 'image' ? (
              <RecordInput
                projectId={id}
                imageFolder={document.attributes.ImageFileFolder ?? ''}
                field={field}
                item={item}
                value={presentedValue}
                binaryTypeValue={
                  writableCompanion && Object.hasOwn(values, writableCompanion)
                    ? values[writableCompanion]
                    : companionSource
                      ? original?.values[companionSource]
                      : undefined
                }
                props={{ 'aria-label': caption, disabled, 'aria-invalid': !!state?.invalid }}
                binaryReads={binaryReads}
                onChange={(value) => onChange((current) => ({ ...current, [field.id]: value }))}
                onBinaryChange={(value, extension) =>
                  onChange(
                    (current) => ({
                      ...current,
                      [field.id]: value,
                      ...(writableCompanion ? { [writableCompanion]: extension } : {}),
                    }),
                    field.id,
                  )
                }
              />
            ) : field.type === 'LONG VARCHAR' || (field.type === 'VARCHAR' && field.size > 150) ? (
              <textarea {...common} rows={layout.rows} maxLength={field.size || undefined} />
            ) : (
              <input
                {...common}
                type={field.type === 'DATE' ? 'date' : 'text'}
                inputMode={
                  ['INTEGER', 'SMALLINT', 'BIGINT', 'DECIMAL', 'NUMERIC'].includes(field.type)
                    ? 'decimal'
                    : undefined
                }
                maxLength={
                  ['CHAR', 'VARCHAR'].includes(field.type) ? field.size || undefined : undefined
                }
              />
            )}
            <PromptButton
              id={id}
              callerFunctionId={callerFunctionId}
              document={document}
              onInvoke={onPrompt ? () => onPrompt(item.source) : undefined}
              options={item.options}
              caption={caption}
              disabled={
                promptDisabled ||
                (disabled &&
                  !(
                    resolved.reference &&
                    /(?:^|,)PROMPT_LIST(?:,|$)|(?:^|,)PROMPT_CALL\(/.test(item.options) &&
                    state?.enabled !== false &&
                    state?.editable !== false
                  )) ||
                /(?:^|,)(?:NO_EDIT|NON_EDITABLE)(?:,|$)/.test(item.options)
              }
              read={(source) => {
                const resolved = sourceField(document, table, source);
                return resolved && !resolved.reference
                  ? (values[resolved.field.id] ?? '')
                  : (values[source] ?? original?.values[source]);
              }}
              onApply={(mapped) =>
                onChange((current) => applyFormPrompt(document, table, current, mapped, locked))
              }
            />
            {layout.comment && <small>{layout.comment}</small>}
            {original && <FieldPresentation record={original} source={item.source} />}
          </label>
        );
      })}
    </div>
  ));
}
