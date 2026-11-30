import {
  assertRuntimeFetchActive,
  awaitRuntimeOperation,
  captureRuntimeAcknowledgement,
  runtimeFetch,
  runtimeMarkerKey,
  runtimeStartMarker,
  runtimeStartNotDispatched,
} from './runtime-fetch';
import { activityTimeout } from './activity';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type {
  AppPage,
  ExecuteQuery,
  ExecutionState,
  ModelDocument,
  ModelFunction,
  RecordValues,
  ExecutionReply,
  RetainedAggregateCheckRequest,
  RetainedAggregateRemovalRequest,
  RetainedAggregateRemovalReply,
  ScriptParameters,
} from '@xtea/model';
import { listChildMessage, xf100SelectionMode, screenDialogSize } from '@xtea/model';
import {
  Modal,
  Notice,
  RuntimeTimerStopContext,
  RuntimeAncestorTimerStopContext,
} from './components';
import {
  CheckpointConflictError,
  ListClosedError,
  errorMessage,
  readResponse,
  checkpointConflict,
  checkpointRetry,
  type CheckpointRetry,
} from './api';
import { FunctionPrompt } from './FunctionPrompt';
import { ExecutionRecord } from './ExecutionRecord';
import { ExecutionLog, ExecutionMessage } from './ExecutionMessage';
import { useBinaryReadTracker } from './RecordBinaryInput';
import { ExecutionHeader } from './ExecutionHeader';
import { ExecutionHeaderTree } from './ExecutionHeaderTree';
import { ExecutionHeaderRead } from './ExecutionHeaderRead';
import { ReferencePicker } from './ReferencePicker';
import { ExecutionCheckList } from './ExecutionCheckList';
import { ExecutionOption } from './ExecutionOption';
import { ExecutionWorkspaceFile } from './ExecutionWorkspaceFile';
import { TimerConsole } from './TimerConsole';
import { ExecutionInputDialog, inputDialogWidth } from './ExecutionInputDialog';
import { ExecutionBatch } from './ExecutionBatch';
import { AggregateEditor } from './AggregateEditor';
import {
  ExecutionReturnContext,
  ExecutionOutputContext,
  ExecutionStartGuardContext,
  useExecutionStartGuard,
  useRetirementGeneration,
} from './ExecutionReturnContext';
import { RuntimeFocusProvider, RuntimeHelp } from './runtime-controls';
import { recoverTerminalAggregateChild } from './aggregate-child-recovery';
import { downloadRuntimeFile } from './runtime-download';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import './runtime-output.css';
import type { ExcelOutputInput } from '@xtea/model';

type InputDraftPending = NonNullable<ExecutionState['pending']>;
/** A successful HTTP status alone does not prove which invocation ran. */
function validStartResponse(value: unknown, functionId: string): value is ExecutionState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const state = value as Partial<ExecutionState>;
  if (
    typeof state.id !== 'string' ||
    !state.id ||
    state.functionId !== functionId ||
    !['running', 'waiting', 'completed', 'failed', 'cancelled'].includes(state.status ?? '') ||
    !Number.isInteger(state.commits) ||
    !Array.isArray(state.logs) ||
    !state.logs.every((line) => typeof line === 'string')
  )
    return false;
  if (
    state.pending &&
    (typeof state.pending.stepId !== 'string' ||
      !state.pending.stepId ||
      !state.pending.dialog ||
      typeof state.pending.dialog.kind !== 'string' ||
      !Array.isArray(state.pending.dialog.fields))
  )
    return false;
  if (
    state.console &&
    (!Array.isArray(state.console.lines) || typeof state.console.title !== 'string')
  )
    return false;
  return true;
}
function checkpointRunResponse(
  status: number,
  data: unknown,
  path: string,
  current?: ExecutionState,
) {
  if (status !== 409 || !current || !path.startsWith(`/runs/${current.id}/`)) return false;
  return (
    validStartResponse(data, current.functionId) &&
    data.id === current.id &&
    !!checkpointConflict(data.checkpointConflict)
  );
}

export function inputDraftKey(project: string, run: string, pending: InputDraftPending) {
  return `xtea-input:${project}:${run}:${pending.stepId}`;
}

/** Browser drafts are untrusted, step-scoped input, never executable definitions.
 * Passwords and non-editable/hidden fields are deliberately not persisted. */
export function inputDraft(pending: InputDraftPending, raw: unknown) {
  if (pending.dialog.kind !== 'input' || !raw || typeof raw !== 'object') return;
  const draft = raw as {
    values?: ScriptParameters;
    items?: Record<string, number>;
    error?: string;
  };
  if (!draft.values || typeof draft.values !== 'object' || Array.isArray(draft.values)) return;
  const values: ScriptParameters = {};
  const items: Record<string, number> = {};
  for (const field of pending.dialog.fields) {
    if (field.area === -1 || !field.editable || field.type === 'PASSWORD') continue;
    const value = draft.values[field.key];
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value))
      values[field.key] = value;
    const index = draft.items?.[field.key];
    if (
      field.type === 'LISTBOX' &&
      Number.isInteger(index) &&
      index! >= 0 &&
      index! < field.items.length
    ) {
      items[field.key] = index!;
      values[field.key] = field.items[index!]!.value;
    }
  }
  return { values, items, error: typeof draft.error === 'string' ? draft.error : '' };
}

export function ScriptLauncher({
  id,
  fn,
  document,
  definitionRevision,
  parameters = {},
  initialState,
  autoStart = false,
  autoOpenConsole = true,
  embedded = false,
  aggregateInline = false,
  initialAction,
  retainedAggregateOpen = false,
  onFinished,
  onClose,
  onStartResolved,
  onStartFailed,
  runtimeRetirementOwnedByParent = false,
}: {
  id: string;
  fn: ModelFunction;
  document: ModelDocument;
  definitionRevision: number;
  parameters?: RecordValues;
  initialState?: ExecutionState;
  autoStart?: boolean;
  autoOpenConsole?: boolean;
  embedded?: boolean;
  aggregateInline?: boolean;
  initialAction?: 'copy';
  retainedAggregateOpen?: boolean;
  onFinished?: (state: ExecutionState) => void;
  onClose?: () => void;
  onStartResolved?: (state: ExecutionState) => void;
  onStartFailed?: () => void;
  /** The restored runtime aggregate owns this initial detached child run. */
  runtimeRetirementOwnedByParent?: boolean;
}) {
  const autoConsole = autoOpenConsole && fn.type === 'XF000' && !!fn.attributes.TimerOption;
  const [state, setState] = useState<ExecutionState | undefined>(initialState);
  const [liveProgress, setLiveProgress] = useState<ExecutionState['progress']>();
  const [approvalParent, setApprovalParent] = useState<ExecutionState['pending']>();
  const [busy, setBusy] = useState(!!initialState || autoStart || autoConsole);
  const retryDelivery = useRef<{ runId: string; input: CheckpointRetry }>(undefined);
  const [error, setError] = useState('');
  const [recoveryError, setRecoveryError] = useState('');
  const [outputMessage, setOutputMessage] = useState('');
  const outputRequest = useRef<AbortController | undefined>(undefined);
  const [values, setValues] = useState<ScriptParameters>({});
  const [binaryInputs, setBinaryInputs] = useState<string[]>([]);
  const [recordChoiceItems, setRecordChoiceItems] = useState<Record<string, number>>({});
  const recordBinaryReads = useBinaryReadTracker();
  const aggregateBinaryReads = useBinaryReadTracker();
  const [inputItems, setInputItems] = useState<Record<string, number>>({});
  const mounted = useRef(false);
  const current = useRef<ExecutionState | undefined>(initialState);
  const recovering = useRef(!!initialState);
  const stopping = useRef(false);
  const started = useRef<Promise<ExecutionState> | undefined>(undefined);
  const finished = useRef('');
  const handleReturn = useContext(ExecutionReturnContext);
  const publishOutputs = useContext(ExecutionOutputContext);
  const renderScope = useContext(RuntimeRenderScopeContext);
  const [metadata, setMetadata] = useState<{ key: string; error?: string }>();
  const [metadataRetry, setMetadataRetry] = useState(0);
  const shellStartGuard = useContext(ExecutionStartGuardContext);
  const localStartGuard = useExecutionStartGuard(renderScope.role === 'runtime');
  // An owner never uses a reservation, even if a runtime guard is inherited.
  const startGuard =
    renderScope.role === 'runtime' ? (shellStartGuard ?? localStartGuard) : undefined;
  const fetcher =
    renderScope.role === 'runtime' ? (renderScope.fetch ?? runtimeFetch) : runtimeFetch;
  const startOwner = useRef({}).current;
  const uncertainStart = startGuard?.phase === 'uncertain' && startGuard.owner === startOwner;
  const startBlocked = !!startGuard && startGuard.phase !== 'idle';
  const base = '/api/projects/' + encodeURIComponent(id) + '/execute';
  const startPath =
    '/' + encodeURIComponent(fn.id) + (retainedAggregateOpen ? '/aggregate' : '/start');
  const isLaunch = (path: string, method: string) =>
    method === 'POST' && (path === startPath || path.endsWith('/start'));
  const retirement = startGuard?.retirement ?? localStartGuard.retirement;
  const retirementGeneration = useRetirementGeneration(retirement);
  const startAttempt = useRef<
    { controller: AbortController; done: Promise<void>; dispatched: boolean } | undefined
  >(undefined);
  const unresolvedStart = useRef(false);
  // Owner cleanup retains the existing fire-and-forget behavior. Runtime
  // cleanup is instead registered synchronously with the shell barrier below.
  function cancelDeparted(runId: string) {
    void runtimeFetch(base + '/runs/' + runId, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      keepalive: true,
    }).catch(() => undefined);
  }
  async function retireRuntime(signal: AbortSignal) {
    if (mounted.current) return; // StrictMode replay is not a departure.
    startGuard?.detach(startOwner);
    const attempt = startAttempt.current;
    if (attempt) {
      try {
        await awaitRuntimeOperation(attempt.done, signal);
      } catch (error) {
        if (attempt.dispatched) unresolvedStart.current = true;
        attempt.controller.abort();
        throw error;
      }
    }
    if (signal.aborted) throw Error('処理を終了できませんでした。');
    // An unknown start cannot be treated as a disposed run just because it
    // never returned an ID. Recovery/re-authentication is required instead.
    if (unresolvedStart.current) throw Error('前の起動結果を復元して終了してください。');
    const run = current.current;
    if (!run || !['waiting', 'running'].includes(run.status)) return;
    const response = await awaitRuntimeOperation(
      fetcher(base + '/runs/' + encodeURIComponent(run.id), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal,
      }),
      signal,
    );
    if (signal.aborted) throw Error('処理を終了できませんでした。');
    const result: unknown = await awaitRuntimeOperation(response.json(), signal);
    if (signal.aborted) throw Error('処理を終了できませんでした。');
    if (
      !response.ok ||
      !result ||
      typeof result !== 'object' ||
      !('id' in result) ||
      result.id !== run.id ||
      !('status' in result) ||
      !['completed', 'failed', 'cancelled'].includes(String(result.status))
    )
      throw Error('前の処理の終了を確認できませんでした。');
  }
  async function request(path: string, method: string, body?: unknown): Promise<ExecutionState> {
    const watchProgress = (transport: typeof fetch) => {
      const startId =
        isLaunch(path, method) &&
        body &&
        typeof body === 'object' &&
        'requestId' in body &&
        typeof body.requestId === 'string'
          ? body.requestId
          : undefined;
      const runId = method === 'POST' && /^\/runs\/([0-9a-f-]+)\/(?:reply|query)$/.exec(path)?.[1];
      const activityPath = startId
        ? `request/${encodeURIComponent(startId)}`
        : runId
          ? `run/${runId}`
          : undefined;
      const controller = new AbortController();
      let wake: ReturnType<typeof setTimeout> | undefined;
      if (activityPath) {
        // The browser can show an outstanding command even when CPU-bound
        // guest work prevents the server from answering its progress poll.
        setLiveProgress([]);
        const poll = async () => {
          if (!mounted.current || controller.signal.aborted) return;
          try {
            const response = await transport(base + '/progress/' + activityPath, {
              signal: controller.signal,
            });
            if (response.ok) {
              const data = await response.json();
              if (!controller.signal.aborted && mounted.current) setLiveProgress(data.progress);
            }
          } catch {
            /* Progress is optional; the command owns error and replay handling. */
          }
          if (!controller.signal.aborted && mounted.current)
            wake = setTimeout(() => void poll(), 350);
        };
        wake = setTimeout(() => void poll(), 350);
      }
      return () => {
        controller.abort();
        clearTimeout(wake);
        if (activityPath && mounted.current) setLiveProgress(undefined);
      };
    };
    if (!startGuard) {
      // Owner commands retain their original replay/response semantics.
      const stop = watchProgress(fetcher);
      const response = await fetcher(base + path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }).finally(stop);
      const data = await response.json();
      if (!response.ok) {
        if (checkpointRunResponse(response.status, data, path, current.current)) return data;
        if (response.status === 409) {
          const recovered = await recoverTerminalAggregateChild(base, path, current.current);
          if (recovered) return recovered;
        }
        throw new Error(data.error ?? '処理を実行できませんでした。');
      }
      return data;
    }
    const isStart = isLaunch(path, method);
    if (isStart && !startGuard.begin(startOwner)) {
      onStartFailed?.();
      throw Error('前の起動結果を確認してください。');
    }
    let finish: (() => void) | undefined;
    const attempt = isStart
      ? {
          controller: new AbortController(),
          done: new Promise<void>((resolve) => (finish = resolve)),
          dispatched: false,
        }
      : undefined;
    if (attempt) startAttempt.current = attempt;
    const signal = attempt?.controller.signal;
    const requestId =
      body && typeof body === 'object' && 'requestId' in body ? body.requestId : undefined;
    let previous: string | null = null;
    let definitelyNotDispatched = false;
    let stopProgress: (() => void) | undefined;
    try {
      if (attempt) {
        if (!retirement) throw Error('前の処理を安全に終了できません。');
        await awaitRuntimeOperation(retirement.wait(), signal);
        retirement.ensureActive();
        assertRuntimeFetchActive(fetcher);
        if (signal?.aborted || !mounted.current) throw Error('起動は送信されませんでした。');
        try {
          previous = sessionStorage.getItem(runtimeMarkerKey(id, fetcher));
        } catch {
          // The transport will fail closed if required storage is unavailable.
        }
        attempt.dispatched = true;
      }
      stopProgress = watchProgress(fetcher);
      const operation = fetcher(base + path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(signal ? { signal } : {}),
      });
      const response = attempt ? await awaitRuntimeOperation(operation, signal) : await operation;
      if (signal?.aborted) throw Error('通信を中止しました。');
      if (attempt)
        definitelyNotDispatched = await awaitRuntimeOperation(
          runtimeStartNotDispatched(response, requestId),
          signal,
        );
      if (signal?.aborted) throw Error('通信を中止しました。');
      const data = attempt
        ? await awaitRuntimeOperation(response.json(), signal)
        : await response.json();
      if (signal?.aborted) throw Error('通信を中止しました。');
      assertRuntimeFetchActive(fetcher);
      if (!response.ok) {
        if (checkpointRunResponse(response.status, data, path, current.current)) return data;
        if (!isStart && response.status === 409) {
          const recovered = await recoverTerminalAggregateChild(
            base,
            path,
            current.current,
            fetcher,
          );
          assertRuntimeFetchActive(fetcher);
          if (recovered) return recovered;
        }
        throw new Error(data.error ?? '処理を実行できませんでした。');
      }
      if (attempt) {
        if (!validStartResponse(data, fn.id)) throw Error('起動結果を確認できません。');
        // Retirement must see the real run before the start promise settles,
        // even when this launcher has already departed.
        current.current = data;
        unresolvedStart.current = false;
        if (mounted.current) onStartResolved?.(data);
        startGuard.complete(startOwner);
      }
      return data;
    } catch (error) {
      if (attempt) {
        let remaining: string | null | undefined;
        if (definitelyNotDispatched) {
          try {
            remaining = sessionStorage.getItem(runtimeMarkerKey(id, fetcher));
          } catch {
            // An unavailable marker cannot prove earlier work was resolved.
          }
        }
        if (!attempt.dispatched || (definitelyNotDispatched && remaining === null)) {
          unresolvedStart.current = false;
          startGuard.complete(startOwner);
        } else {
          unresolvedStart.current = true;
          retirement?.markStartUncertain(startOwner, retirementGeneration);
          const marker = definitelyNotDispatched
            ? previous
            : typeof requestId === 'string'
              ? runtimeStartMarker(requestId)
              : null;
          // A matching refusal says nothing about a different marker that
          // appeared in the meantime; only its original owner may clear it.
          const acknowledge =
            definitelyNotDispatched && remaining !== previous
              ? () => false
              : captureRuntimeAcknowledgement(id, marker, fetcher);
          startGuard.uncertain(startOwner, acknowledge);
        }
        if (mounted.current) onStartFailed?.();
      }
      throw error;
    } finally {
      stopProgress?.();
      if (attempt) {
        if (startAttempt.current === attempt) startAttempt.current = undefined;
        finish?.();
      }
    }
  }
  function receive(next: ExecutionState, restoreDraft = false) {
    const previous = current.current;
    if (
      previous?.id === next.id &&
      previous.sequence !== undefined &&
      next.sequence !== undefined &&
      next.sequence < previous.sequence
    )
      return;
    if (
      previous?.id === next.id &&
      (previous.sequence === undefined || next.sequence === undefined) &&
      previous.console?.schedule &&
      next.console?.schedule &&
      next.console.schedule.generation < previous.console.schedule.generation
    )
      return;
    if (next.pending?.dialog.kind === 'aggregateRemovalApproval') {
      if (previous?.pending?.dialog.kind === 'aggregate' && previous.pending.dialog.removalApproval)
        setApprovalParent(previous.pending);
    } else setApprovalParent(undefined);
    let draft: ReturnType<typeof inputDraft>;
    try {
      if (
        previous?.pending?.dialog.kind === 'input' &&
        previous.pending.stepId !== next.pending?.stepId
      )
        sessionStorage.removeItem(inputDraftKey(id, previous.id, previous.pending));
      if (restoreDraft && next.pending?.dialog.kind === 'input')
        draft = inputDraft(
          next.pending,
          JSON.parse(sessionStorage.getItem(inputDraftKey(id, next.id, next.pending)) ?? 'null'),
        );
    } catch {
      // Recovery remains usable when optional browser storage is unavailable.
    }
    if (restoreDraft) {
      recovering.current = false;
      if (mounted.current) setRecoveryError('');
    }
    if (draft) setError(draft.error);
    if (
      previous?.pending?.dialog.kind === 'checklist' &&
      previous.pending.stepId !== next.pending?.stepId
    ) {
      try {
        sessionStorage.removeItem(`xtea-checklist:${id}:${previous.id}:${previous.pending.stepId}`);
      } catch {
        // Browser draft storage is optional; server step IDs prevent reuse.
      }
    }
    current.current = next;
    if (!mounted.current) {
      if (!startGuard && ['waiting', 'running'].includes(next.status)) cancelDeparted(next.id);
      return;
    }
    recordBinaryReads.cancel();
    aggregateBinaryReads.cancel();
    setState(next);
    setBinaryInputs([]);
    setRecordChoiceItems({});
    setInputItems({
      ...Object.fromEntries(
        next.pending?.dialog.fields
          .filter((field) => field.type === 'LISTBOX')
          .map((field) => [
            field.key,
            field.itemIndex ??
              field.items.findIndex(
                (item) => JSON.stringify(item.value) === JSON.stringify(field.value),
              ),
          ]) ?? [],
      ),
      ...draft?.items,
    });
    setValues(
      next.pending?.dialog.kind === 'record'
        ? next.pending.dialog.values
        : {
            ...Object.fromEntries(
              next.pending?.dialog.fields.map((field) => [field.key, field.value]) ?? [],
            ),
            ...draft?.values,
          },
    );
    if (
      !next.checkpointConflict &&
      (['completed', 'cancelled'].includes(next.status) ||
        (renderScope.role === 'runtime' && next.status === 'failed')) &&
      finished.current !== next.id
    ) {
      finished.current = next.id;
      if (next.status === 'completed' && next.outputs?.length) publishOutputs(next);
      if (!handleReturn(next)) onFinished?.(next);
    }
  }
  useEffect(() => {
    mounted.current = true;
    // A browser reload can recover the suspended run via the authenticated session.
    if (initialState) started.current ??= request('/runs/' + initialState.id, 'GET');
    else if (autoStart || autoConsole) {
      started.current ??= request(startPath, 'POST', {
        requestId: crypto.randomUUID(),
        definitionRevision,
        parameters,
      }).then(async (state) => {
        current.current = state;
        if (
          initialAction &&
          (!startGuard || mounted.current) &&
          state.pending?.dialog.kind === 'record'
        )
          return request('/runs/' + state.id + '/reply', 'POST', {
            stepId: state.pending.stepId,
            action: initialAction,
            values: {},
          });
        return state;
      });
    }
    // Do not accept edits until recovery finishes: receive replaces the draft.
    // Share the request across StrictMode mounts so a late duplicate cannot reset it.
    void started.current
      ?.then((next) => receive(next, !!initialState))
      .catch((error) => {
        if (mounted.current) {
          if (initialState) {
            if (recovering.current) setRecoveryError(errorMessage(error));
          } else setError(errorMessage(error));
        }
      })
      .finally(() => {
        if (mounted.current) setBusy(false);
      });
    return () => {
      mounted.current = false;
      outputRequest.current?.abort();
      const run = current.current;
      const managedByParent =
        !!startGuard &&
        runtimeRetirementOwnedByParent &&
        !startAttempt.current &&
        (!run || run.id === initialState?.id);
      if (managedByParent) {
        // The restored aggregate registers one retirement for this child;
        // a duplicate DELETE could turn confirmed disposal into a false 404.
        activityTimeout(() => {
          if (!mounted.current) startGuard.detach(startOwner);
        }, 0);
      } else if (startGuard && retirement) {
        // Detachment is independent of disposal: even a closed or timed-out
        // barrier must leave an uncertain reservation visible to the shell.
        activityTimeout(() => {
          if (!mounted.current) startGuard.detach(startOwner);
        }, 0);
        // Registration is synchronous: the next launcher must see its
        // predecessor even before the deferred StrictMode check runs.
        try {
          retirement.retire(retireRuntime, {
            generation: retirementGeneration,
            canEndSession: () => !unresolvedStart.current && !startAttempt.current,
          });
        } catch {
          // A closed authentication lifetime must not start more work.
          startGuard.detach(startOwner);
        }
      } else {
        // Preserve the owner path's existing asynchronous cleanup.
        activityTimeout(() => {
          if (mounted.current) return;
          if (run && ['waiting', 'running'].includes(run.status)) cancelDeparted(run.id);
        }, 0);
      }
    };
    // One mounted launcher owns this run. Switching functions ends it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, fn.id]);
  useEffect(() => {
    if (busy || recoveryError || state?.pending?.dialog.kind !== 'input') return;
    try {
      const draft = inputDraft(state.pending, { values, items: inputItems, error });
      sessionStorage.setItem(inputDraftKey(id, state.id, state.pending), JSON.stringify(draft));
    } catch {
      // Storage is optional; an in-memory rejected draft still survives retries.
    }
  }, [id, state, values, inputItems, error, busy, recoveryError]);
  async function outputExcel(input: Omit<ExcelOutputInput, 'stepId'>) {
    const run = current.current;
    if (
      busy ||
      !run?.pending ||
      (run.pending.dialog.kind === 'record' && recordBinaryReads.isPending()) ||
      (run.pending.dialog.kind === 'aggregate' && aggregateBinaryReads.isPending())
    )
      return;
    setBusy(true);
    setError('');
    setOutputMessage('');
    const controller = new AbortController();
    outputRequest.current = controller;
    try {
      const warning = await downloadRuntimeFile(
        base + '/runs/' + run.id + '/output/excel',
        { ...input, stepId: run.pending.stepId },
        controller.signal,
        fetcher,
      );
      if (mounted.current)
        setOutputMessage('Excelファイルを出力しました。' + (warning ? ' ' + warning : ''));
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted) setError(errorMessage(cause));
    } finally {
      if (outputRequest.current === controller) outputRequest.current = undefined;
      if (mounted.current) setBusy(false);
    }
  }
  async function act(path: string, method: string, body: unknown) {
    const cancellingConflict =
      current.current?.checkpointConflict &&
      method === 'DELETE' &&
      path === '/runs/' + current.current.id;
    if (busy || (current.current?.checkpointConflict && !cancellingConflict)) return;
    const reply = body as Partial<ExecutionReply> | undefined;
    const dialog = current.current?.pending?.dialog;
    const binaryReads =
      dialog?.kind === 'record'
        ? recordBinaryReads
        : dialog?.kind === 'aggregate'
          ? aggregateBinaryReads
          : undefined;
    if (binaryReads?.isPending()) {
      if (!reply?.cancel) return;
      binaryReads.cancel();
    }
    if (
      path.endsWith('/reply') &&
      reply?.action?.endsWith('Button') &&
      dialog &&
      'buttons' in dialog
    ) {
      const button = dialog.buttons?.find((b) => b.id === reply.source);
      if (button && ['OUTPUT', 'output'].includes(button.action ?? '')) {
        await outputExcel({
          source: button.id,
          values: (reply.values ?? {}) as RecordValues,
          edits: reply.edits,
          batchValues: reply.batchValues,
        });
        return;
      }
    }
    setOutputMessage('');
    setBusy(true);
    setError('');
    try {
      receive(await request(path, method, body));
    } catch (error) {
      if (mounted.current) setError(errorMessage(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function retryRunCheckpoint() {
    const run = current.current;
    const conflict = checkpointConflict(run?.checkpointConflict);
    if (!run || !conflict || busy) return;
    let delivery = retryDelivery.current;
    if (delivery?.runId !== run.id || delivery.input.checkpointId !== conflict.checkpointId) {
      delivery = { runId: run.id, input: checkpointRetry(conflict) };
      retryDelivery.current = delivery;
    }
    setBusy(true);
    setError('');
    try {
      const next = await request(`/runs/${run.id}/checkpoint/retry`, 'POST', delivery.input);
      if (current.current?.id !== run.id) return;
      retryDelivery.current = undefined;
      receive(next);
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  const pending = state?.pending;
  const approvingRemoval = pending?.dialog.kind === 'aggregateRemovalApproval';
  const aggregatePending = approvingRemoval ? approvalParent : pending;
  const timerSchedule = state?.console?.schedule;
  useEffect(() => {
    if (
      busy ||
      !state ||
      !pending ||
      pending.dialog.kind !== 'timerConsole' ||
      !timerSchedule?.armed ||
      timerSchedule.target === undefined
    )
      return;
    let remaining = Math.max(0, timerSchedule.target - timerSchedule.serverNow);
    let handle: ReturnType<typeof setTimeout>;
    const wake = () => {
      const delay = Math.min(remaining, 2_147_483_647);
      handle = setTimeout(() => {
        remaining -= delay;
        if (remaining > 0) wake();
        else
          void act('/runs/' + state.id + '/reply', 'POST', {
            stepId: pending.stepId,
            choice: 2,
            values: { generation: timerSchedule.generation, target: timerSchedule.target },
          });
      }, delay);
    };
    wake();
    return () => clearTimeout(handle);
    // A server generation/target and input step uniquely identify this wake-up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    state?.id,
    pending?.stepId,
    timerSchedule?.armed,
    timerSchedule?.generation,
    timerSchedule?.target,
    busy,
  ]);
  useEffect(() => {
    if (!state || pending?.dialog.kind !== 'timerConsole' || !timerSchedule?.armed) return;
    const runId = state.id;
    const generation = timerSchedule.generation;
    let active = true;
    let inFlight = false;
    const renew = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const response = await fetcher(base + '/runs/' + runId + '/timer/heartbeat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ generation }),
        });
        await response.arrayBuffer();
        assertRuntimeFetchActive(fetcher);
        // A concurrent Stop or tick legitimately changes the generation/step. A
        // terminal owner, however, must be shown rather than silently left armed.
        if (response.status === 409) {
          const fresh = await request('/runs/' + runId, 'GET');
          if (active && ['completed', 'failed', 'cancelled'].includes(fresh.status)) receive(fresh);
          return;
        }
        if (!response.ok) throw new Error('HTTP ' + response.status);
        if (active)
          setError((previous) =>
            previous.startsWith('タイマーの接続を維持できませんでした。') ? '' : previous,
          );
      } catch (cause) {
        if (
          active &&
          mounted.current &&
          current.current?.console?.schedule?.generation === generation
        )
          setError('タイマーの接続を維持できませんでした。' + errorMessage(cause));
      } finally {
        inFlight = false;
      }
    };
    void renew();
    const heartbeat = setInterval(() => void renew(), 60000);
    return () => {
      active = false;
      clearInterval(heartbeat);
    };
    // Each server input step has a fresh owner/lease snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.id, pending?.stepId, timerSchedule?.armed, timerSchedule?.generation]);
  async function stopTimer(ancestorGeneration?: number) {
    const run = current.current;
    const schedule = run?.console?.schedule;
    const requested = ancestorGeneration ?? schedule?.generation;
    if (
      !run ||
      requested === undefined ||
      stopping.current ||
      (ancestorGeneration === undefined
        ? !schedule?.armed
        : !run.suspendedTimers?.some((timer) => timer.generation === requested))
    )
      return;
    stopping.current = true;
    try {
      const next = await request('/runs/' + run.id + '/timer/stop', 'POST', {
        generation: requested,
      });
      if (!mounted.current) return;
      if (!next.console?.schedule) {
        // A Stop for the previously visible parent can overtake its transition
        // into an immediate child console. Adopt that authoritative child step.
        if (next.status === 'waiting' && next.pending?.stepId !== run.pending?.stepId)
          receive(next, recovering.current);
        else {
          const candidate = current.current;
          if (
            candidate?.id === next.id &&
            (candidate.sequence === undefined ||
              next.sequence === undefined ||
              next.sequence >= candidate.sequence)
          ) {
            current.current = {
              ...candidate,
              sequence: next.sequence ?? candidate.sequence,
              console: next.console,
              suspendedTimers: next.suspendedTimers,
            };
            setState((previous) =>
              previous?.id === next.id &&
              (previous.sequence === undefined ||
                next.sequence === undefined ||
                next.sequence >= previous.sequence)
                ? {
                    ...previous,
                    sequence: next.sequence ?? previous.sequence,
                    console: next.console,
                    suspendedTimers: next.suspendedTimers,
                  }
                : previous,
            );
          }
        }
        return;
      }
      const generation = next.console.schedule.generation;
      const isCurrent = (candidate: ExecutionState | undefined) => {
        if (
          candidate?.id !== next.id ||
          ['completed', 'failed', 'cancelled'].includes(candidate.status)
        )
          return false;
        if (candidate.sequence !== undefined && next.sequence !== undefined)
          return next.sequence >= candidate.sequence;
        const seen = candidate.console?.schedule?.generation;
        return (
          seen !== undefined &&
          seen <= generation &&
          !(candidate.pending?.stepId !== run.pending?.stepId && seen === generation)
        );
      };
      if (!isCurrent(current.current)) return;
      // Stop may overtake a completed tick/child response while act() is busy.
      // Adopt the new server step together with its generation; for the same
      // suspended step retain the user's unsent draft and binary reads.
      const changedStep = next.pending?.stepId !== current.current?.pending?.stepId;
      if (
        next.status === 'waiting' &&
        next.pending &&
        (changedStep ||
          recovering.current ||
          (next.pending.dialog.kind === 'timerConsole' && !busy))
      )
        receive(next, recovering.current);
      else {
        current.current = {
          ...current.current!,
          sequence: next.sequence ?? current.current!.sequence,
          console: next.console,
          suspendedTimers: next.suspendedTimers,
        };
        setState((previous) =>
          isCurrent(previous)
            ? {
                ...previous!,
                sequence: next.sequence ?? previous!.sequence,
                console: next.console,
                suspendedTimers: next.suspendedTimers,
              }
            : previous,
        );
      }
    } catch (cause) {
      // A failed Stop can arrive after Exit has replaced this console with a
      // sibling. Report it only while the targeted reservation is still live;
      // a suspended ancestor remains relevant even when its child is visible.
      const active = current.current;
      const activeSchedule = active?.console?.schedule;
      if (
        mounted.current &&
        active?.id === run.id &&
        !['completed', 'failed', 'cancelled'].includes(active.status) &&
        ((activeSchedule?.armed && activeSchedule.generation === requested) ||
          active.suspendedTimers?.some((timer) => timer.generation === requested))
      )
        setError(errorMessage(cause));
    } finally {
      stopping.current = false;
    }
  }
  const loadSelection = useCallback(
    async (
      query: ExecuteQuery,
      selections?: NonNullable<ExecutionReply['selections']>,
    ): Promise<AppPage> => {
      if (pending?.dialog.kind === 'selection' && !pending.dialog.referenceId) {
        const selectionDialog = pending.dialog;
        setBusy(true);
        setError('');
        try {
          let next = await request('/runs/' + state!.id + '/reply', 'POST', {
            stepId: pending.stepId,
            action: 'selectionQuery',
            query,
            selections,
            values: {},
          });
          const page =
            next.pending?.dialog.kind === 'selection' ? next.pending.dialog.page : undefined;
          const fn = document.functions.find((item) => item.id === selectionDialog.functionId);
          if (
            page &&
            fn?.attributes.ProcessRowIfOnlyOne === 'T' &&
            !page.hasMore &&
            page.records.length === 1 &&
            ['single', 'detail'].includes(xf100SelectionMode(fn))
          )
            next = await request('/runs/' + state!.id, 'GET');
          receive(next);
          // A read rule may have suspended into a child/dialog instead of producing a page.
          // The old picker is unmounted by receive; its load promise still has a valid result.
          return page ?? { records: [], total: 0, offset: 0, limit: 50 };
        } finally {
          if (mounted.current) setBusy(false);
        }
      }
      const response = await fetcher(base + '/runs/' + state?.id + '/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepId: pending?.stepId, query }),
      });
      const data = await response.json();
      assertRuntimeFetchActive(fetcher);
      if (!response.ok) {
        if (data?.kind === 'closed')
          throw new ListClosedError(data.error ?? '候補の読取を終了しました。');
        if (data?.kind !== 'checkpoint-conflict')
          throw new Error(data.error ?? '候補を読み込めませんでした。');
        try {
          await readResponse({ ok: false, json: async () => data });
        } catch (cause) {
          if (cause instanceof CheckpointConflictError) {
            // The query projection has no execution state. Observe the same run;
            // do not re-send the query or submit another reply to its held step.
            const next = await request('/runs/' + state?.id, 'GET');
            if (next.checkpointConflict?.checkpointId === cause.checkpointId) receive(next);
          }
          throw cause;
        }
      }
      const queriedSelection = pending?.dialog.kind === 'selection' ? pending.dialog : undefined;
      const queriedFunction = document.functions.find(
        (item) => item.id === queriedSelection?.functionId,
      );
      if (
        queriedSelection &&
        !queriedSelection.referenceId &&
        queriedFunction &&
        queriedFunction.attributes.ProcessRowIfOnlyOne === 'T' &&
        !data.hasMore &&
        data.records?.length === 1 &&
        ['single', 'detail'].includes(xf100SelectionMode(queriedFunction))
      ) {
        // The server consumed this step during the read; retrieve the next dialog/result.
        const next = await request('/runs/' + state?.id, 'GET');
        receive(next);
      }
      return data;
    },
    // receive is stable for the life of this mounted launcher; the selection step gates replay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [base, state?.id, pending?.stepId],
  );
  const queryHeader = useCallback(
    (query: ExecuteQuery) => {
      if (busy || !state || !pending) return;
      void act('/runs/' + state.id + '/reply', 'POST', {
        stepId: pending.stepId,
        action: 'headerQuery',
        query,
        values: {},
      });
      // act uses the same authenticated run and reply/replay contract as every screen action.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [busy, state?.id, pending?.stepId],
  );
  const selection = pending?.dialog.kind === 'selection' ? pending.dialog : undefined;
  const record = pending?.dialog.kind === 'record' ? pending.dialog : undefined;
  const header = pending?.dialog.kind === 'header' ? pending.dialog : undefined;
  const selectionFunction =
    selection && document.functions.find((item) => item.id === selection.functionId);
  const selectionTable =
    selectionFunction && document.tables.find((item) => item.id === selectionFunction.table);
  const running = state && ['running', 'waiting'].includes(state.status);
  const reply = (
    cancel: boolean,
    choice?: number,
    action?: ExecutionReply['action'],
    source?: string,
  ) => {
    if (state && pending)
      void act('/runs/' + state.id + '/reply', 'POST', {
        stepId: pending.stepId,
        cancel,
        choice,
        action,
        source,
        values,
        ...(!cancel && pending.dialog.kind === 'record'
          ? {
              ...(binaryInputs.length ? { binaryInputs } : {}),
              ...(Object.keys(recordChoiceItems).length ? { recordChoiceItems } : {}),
            }
          : {}),
        ...(pending.dialog.kind === 'input' ? { inputItems } : {}),
      });
  };
  const select = async (row: AppPage['records'][number]) => {
    if (state && pending)
      await act('/runs/' + state.id + '/reply', 'POST', {
        stepId: pending.stepId,
        cancel: false,
        values: {},
        selection: { key: row.key, revision: row.revision },
      });
  };
  const metadataKey =
    renderScope.role === 'runtime' && running && pending
      ? JSON.stringify([state?.id, pending.stepId])
      : '';
  const metadataRunId = metadataKey ? state!.id : '';
  const metadataStepId = metadataKey ? pending!.stepId : '';
  const refreshMetadata = renderScope.role === 'runtime' ? renderScope.refresh : undefined;
  useEffect(() => {
    if (!metadataKey) return;
    let active = true;
    if (!refreshMetadata) {
      setMetadata({ key: metadataKey, error: '実行画面の権限を確認できません。' });
      return;
    }
    void refreshMetadata({ runId: metadataRunId, stepId: metadataStepId }).then(
      () => {
        if (active) setMetadata({ key: metadataKey });
      },
      (error) => {
        if (active) setMetadata({ key: metadataKey, error: errorMessage(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [metadataKey, metadataRunId, metadataStepId, refreshMetadata, metadataRetry]);
  const outputNotice = outputMessage ? (
    <p role="status" aria-atomic="true" className="success-notice runtime-output-notice">
      {outputMessage}
    </p>
  ) : undefined;
  if (metadataKey && metadata?.key !== metadataKey)
    return <div role="status">実行画面を確認しています…</div>;
  if (metadataKey && metadata?.error)
    return (
      <div role="alert">
        {metadata.error}
        <button className="button secondary" onClick={() => setMetadataRetry((value) => value + 1)}>
          実行画面を再確認
        </button>
      </div>
    );
  const pendingFunction =
    pending && 'functionId' in pending.dialog ? pending.dialog.functionId : undefined;
  if (
    metadataKey &&
    pendingFunction &&
    !document.functions.some((item) => item.id === pendingFunction)
  )
    return (
      <div role="alert">
        実行中の機能を安全に表示できません。
        <button className="button secondary" onClick={() => setMetadataRetry((value) => value + 1)}>
          実行画面を再確認
        </button>
      </div>
    );
  if (recoveryError)
    return (
      <Modal title="実行の復元" onClose={() => {}} dismissible={false} busy={busy}>
        <Notice>{recoveryError}</Notice>
        <button
          className="button primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              receive(await request('/runs/' + initialState!.id, 'GET'), true);
              setRecoveryError('');
            } catch (cause) {
              setRecoveryError(errorMessage(cause));
            } finally {
              setBusy(false);
            }
          }}
        >
          復元を再試行
        </button>
      </Modal>
    );
  const startWarning = uncertainStart && (
    <div role="alert">
      <p>
        起動の結果を確認できません。すでに保存された変更を確認してください。自動的に再実行しません。
      </p>
      <button
        className="button secondary"
        disabled={busy}
        onClick={() => startGuard?.acknowledge(startOwner)}
      >
        保存状況を確認して新規実行を許可
      </button>
    </div>
  );
  if (state?.checkpointConflict)
    return (
      <div className="function-runtime script-launcher">
        <Notice>{state.checkpointConflict.message}</Notice>
        {error && <Notice>{error}</Notice>}
        <button
          className="button secondary"
          type="button"
          disabled={busy}
          onClick={() => void retryRunCheckpoint()}
        >
          保存の再試行を要求
        </button>
        <button
          className="button secondary"
          type="button"
          disabled={busy}
          onClick={() => void act('/runs/' + state.id, 'DELETE', {})}
        >
          処理を中止
        </button>
      </div>
    );
  const content = (
    <div className="function-runtime script-launcher">
      {(!embedded || !!state?.console) && startWarning}
      {state?.activityLogUnavailable && <Notice>実行履歴を保存できませんでした。</Notice>}
      {liveProgress?.length === 0 && <progress aria-label="処理の応答待ち" />}
      {(liveProgress ?? state?.progress)?.map((item) => {
        const label = item.text || item.functionId || '処理の進捗';
        return (
          <label key={item.frameId}>
            {label} ({item.value}/{item.max}){' '}
            <progress aria-label={label} max={item.max} value={item.value} />
          </label>
        );
      })}
      {!embedded && !state?.console && (
        <>
          <div className="section-heading">
            <div>
              <h2>{fn.name}</h2>
              <p className="muted">
                {fn.description || '処理を開始し、表示される案内に沿って入力してください。'}
              </p>
            </div>
          </div>
          {error && <Notice>{error}</Notice>}
          {state?.error && <Notice>{state.error}</Notice>}
          {!!state?.commits && (
            <p className="muted">{state.commits}回の変更確定が完了しています。</p>
          )}
          {state?.status === 'completed' && (
            <p className="success-notice" role="status">
              {state.result ? listChildMessage(state.result) : '処理が完了しました。'}
            </p>
          )}
          {state?.status === 'cancelled' && <p role="status">処理を中止しました。</p>}
          {!!state?.logs.length && (
            <div className="execution-log" role="log" aria-label="処理ログ">
              <ExecutionLog
                lines={state.logs}
                errorIndices={!state.pending && !state.error ? state.errorLogIndices : undefined}
                diagnostics={!state.pending && !state.error ? state.errorDiagnostics : undefined}
              />
            </div>
          )}
          {!running && (
            <button
              className="button primary"
              disabled={busy || startBlocked}
              onClick={() =>
                void act('/' + encodeURIComponent(fn.id) + '/start', 'POST', {
                  requestId: crypto.randomUUID(),
                  definitionRevision,
                  parameters,
                })
              }
            >
              {busy ? '実行しています…' : '処理を開始'}
            </button>
          )}
          {running && (
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => void act('/runs/' + state.id, 'DELETE', {})}
            >
              処理を中止
            </button>
          )}
        </>
      )}
      {state?.console && (
        <TimerConsole
          state={state}
          busy={busy || startBlocked}
          error={error}
          onStart={(input) =>
            state.pending &&
            void act('/runs/' + state.id + '/reply', 'POST', {
              stepId: state.pending.stepId,
              choice: 0,
              values: input ?? {},
            })
          }
          onStop={() => void stopTimer()}
          onStopAncestor={(generation) => void stopTimer(generation)}
          onExit={() =>
            state.pending &&
            void act('/runs/' + state.id + '/reply', 'POST', {
              stepId: state.pending.stepId,
              choice: 1,
              values: {},
            })
          }
          onEscape={() =>
            state.pending &&
            void act('/runs/' + state.id + '/reply', 'POST', {
              stepId: state.pending.stepId,
              choice: 4,
              values: {},
            })
          }
          onReopen={() =>
            void act('/' + encodeURIComponent(fn.id) + '/start', 'POST', {
              requestId: crypto.randomUUID(),
              definitionRevision,
              parameters,
            })
          }
        />
      )}
      {embedded &&
        !pending &&
        !state?.console &&
        (error || state?.status === 'failed' || uncertainStart) &&
        (startGuard ? (
          <Modal title={fn.name} onClose={onClose!} dismissible={!uncertainStart} busy={busy}>
            {(error || state?.error) && <Notice>{error || state?.error}</Notice>}
            {startWarning}
          </Modal>
        ) : (
          <Modal title={fn.name} onClose={onClose!}>
            <Notice>{error || state?.error}</Notice>
          </Modal>
        ))}
      {aggregatePending?.dialog.kind === 'aggregate' &&
        (() => {
          // Keep the draft and selection mounted under the private approval.
          const pending = aggregatePending;
          const dialog = aggregatePending.dialog;
          const aggregateFunction = document.functions.find(
            (item) => item.id === dialog.functionId,
          )!;
          const editor = (
            <>
              {outputNotice}
              {error && <Notice>{error}</Notice>}
              <AggregateEditor
                id={id}
                document={document}
                fn={aggregateFunction}
                headerKey={dialog.input?.key ?? dialog.snapshot.header.key}
                binaryReads={aggregateBinaryReads}
                retained={{
                  dialog,
                  busy: busy || approvingRemoval,
                  remove:
                    dialog.removalApproval &&
                    ((aggregate, rowIndex, source) => {
                      if (!busy)
                        void act('/runs/' + state!.id + '/reply', 'POST', {
                          stepId: pending.stepId,
                          action: 'aggregateRemove',
                          source,
                          rowIndex,
                          aggregate,
                        } satisfies RetainedAggregateRemovalRequest);
                    }),
                  output: (aggregate, source) => {
                    if (dialog.closingAfterDeleteVeto) {
                      if (!busy)
                        void act('/runs/' + state!.id + '/reply', 'POST', {
                          stepId: pending.stepId,
                          action: 'aggregateOutput',
                          values: {},
                        });
                    } else void outputExcel({ source, values: {}, aggregate });
                  },
                  removeAfterVeto: () => {
                    if (!busy)
                      void act('/runs/' + state!.id + '/reply', 'POST', {
                        stepId: pending.stepId,
                        action: 'aggregateRemove',
                        values: {},
                      });
                  },
                  close: (menu) => {
                    if (!busy) reply(true, undefined, undefined, menu ? 'MENU' : undefined);
                  },
                  prompt: (aggregate, source, aggregatePromptRow) => {
                    if (!busy)
                      void act('/runs/' + state!.id + '/reply', 'POST', {
                        stepId: pending.stepId,
                        action: 'prompt',
                        aggregate,
                        source,
                        aggregatePromptRow,
                        values: {},
                      });
                  },
                  addition: async (aggregateAddition) => {
                    if (busy) return;
                    setBusy(true);
                    setError('');
                    try {
                      const next = await request('/runs/' + state!.id + '/reply', 'POST', {
                        stepId: pending.stepId,
                        action: 'aggregateAddition',
                        aggregateAddition,
                        values: {},
                      });
                      receive(next);
                      if (next.pending?.dialog.kind === 'aggregate') {
                        const { message, snapshot } = next.pending.dialog;
                        if (message) {
                          // The editor renders retained errors. Only a live candidate
                          // modal needs the error forwarded inside its focus boundary.
                          if (snapshot.rowAddition?.offerId) throw new Error(message);
                          return;
                        }
                        return snapshot.rowAddition;
                      }
                    } finally {
                      if (mounted.current) setBusy(false);
                    }
                  },
                  reload: () => {
                    if (!busy)
                      void act('/runs/' + state!.id + '/reply', 'POST', {
                        stepId: pending.stepId,
                        action: 'aggregateReload',
                        values: {},
                      });
                  },
                  delete: (aggregate, source) => {
                    if (!busy)
                      void act('/runs/' + state!.id + '/reply', 'POST', {
                        stepId: pending.stepId,
                        action: 'delete',
                        source,
                        aggregate,
                        values: {},
                      });
                  },
                  submit: (aggregate, check) => {
                    if (busy) return;
                    if (check && dialog.removalApproval) {
                      void act('/runs/' + state!.id + '/reply', 'POST', {
                        stepId: pending.stepId,
                        action: 'check',
                        aggregate,
                        values: {},
                        ...(dialog.gridRemovalDraft && { gridDraft: true }),
                      } satisfies RetainedAggregateCheckRequest);
                    } else
                      void act('/runs/' + state!.id + '/reply', 'POST', {
                        stepId: pending.stepId,
                        action: check ? 'check' : 'save',
                        aggregate,
                        values: {},
                      });
                  },
                  preview: async (aggregate, row, staleDraft, beginExecution) => {
                    if (busy) return;
                    setBusy(true);
                    setError('');
                    try {
                      let next = await request('/runs/' + state!.id + '/reply', 'POST', {
                        stepId: pending.stepId,
                        action: 'aggregateRowPrepare',
                        aggregate,
                        row: {
                          ...row,
                          header: aggregate.header,
                          offerRevision: aggregate.offerRevision,
                        },
                        values: {},
                      });
                      // The first turn runs no scripts. Discard stale intent, not
                      // a subset of an arbitrary VM/closure/lexical computation.
                      if (
                        next.pending?.dialog.kind === 'aggregate' &&
                        next.pending.dialog.previewIntent?.rowId === row.rowId &&
                        next.pending.dialog.previewIntent.version === row.version
                      ) {
                        const latest = staleDraft();
                        if (latest)
                          next = await request('/runs/' + state!.id + '/reply', 'POST', {
                            stepId: next.pending.stepId,
                            action: 'aggregateRowDiscard',
                            aggregate: latest,
                            row,
                            values: {},
                          });
                        else {
                          // Match native synchronous BC: hold this acknowledged
                          // input until its calculation and entire script state return.
                          beginExecution();
                          next = await request('/runs/' + state!.id + '/reply', 'POST', {
                            stepId: next.pending.stepId,
                            action: 'aggregateRow',
                            aggregate,
                            row: {
                              ...row,
                              header: aggregate.header,
                              offerRevision: aggregate.offerRevision,
                            },
                            values: {},
                          });
                        }
                      }
                      receive(next);
                      return next.pending?.dialog.kind === 'aggregate'
                        ? next.pending.dialog
                        : undefined;
                    } catch (cause) {
                      setError(errorMessage(cause));
                    } finally {
                      if (mounted.current) setBusy(false);
                    }
                  },
                }}
              />
            </>
          );
          return aggregateInline ? (
            editor
          ) : (
            <Modal
              title={dialog.title}
              width={screenDialogSize(aggregateFunction).width}
              height={screenDialogSize(aggregateFunction).height}
              busy={busy || approvingRemoval}
              focusKey={dialog.functionId}
              onEscape={() => {
                if (!busy) reply(true, undefined, undefined, 'MENU');
              }}
              onClose={() => {
                if (!busy) reply(true);
              }}
            >
              {editor}
            </Modal>
          );
        })()}
      {pending?.dialog.kind === 'aggregateRemovalApproval' &&
        (() => {
          const dialog = pending.dialog;
          const answer = (approve: boolean) => {
            if (!busy)
              void act('/runs/' + state!.id + '/reply', 'POST', {
                stepId: pending.stepId,
                approvalId: dialog.approvalId,
                revision: dialog.revision,
                approve,
              } satisfies RetainedAggregateRemovalReply);
          };
          return (
            <Modal
              key={pending.stepId}
              title={dialog.title}
              busy={busy}
              onClose={() => answer(false)}
            >
              {error && <Notice>{error}</Notice>}
              <ExecutionMessage dialog={dialog} />
              <div className="dialog-actions" data-aggregate-removal-approval>
                <button
                  type="button"
                  className="button danger"
                  disabled={busy}
                  onClick={() => answer(true)}
                >
                  行を削除する
                </button>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy}
                  onClick={() => answer(false)}
                >
                  削除しない
                </button>
              </div>
            </Modal>
          );
        })()}
      {pending?.dialog.kind === 'batch' && (
        <ExecutionBatch
          key={pending.stepId}
          id={id}
          document={document}
          dialog={pending.dialog}
          busy={busy}
          error={error}
          outputNotice={outputNotice}
          onReply={(reply) => {
            if (!busy)
              void act('/runs/' + state!.id + '/reply', 'POST', {
                ...reply,
                stepId: pending.stepId,
              });
          }}
        />
      )}
      {pending && selection?.referenceId && (
        <ReferencePicker
          key={pending.stepId}
          title={selection.title}
          message={selection.message}
          messageSeverity={selection.messageSeverity}
          loadPage={loadSelection}
          onSelect={select}
          onClose={() => {
            if (!busy) reply(true);
          }}
          busy={busy}
          error={error}
        />
      )}
      {pending && selection && !selection.referenceId && selectionFunction && selectionTable && (
        <FunctionPrompt
          key={pending.stepId}
          id={id}
          document={document}
          fn={selectionFunction}
          table={selectionTable}
          parameters={selection.parameters}
          loadPage={loadSelection}
          initialPage={selection.page}
          initialQuery={selection.lastQuery}
          continuationUsesSubmittedFilters={selection.continuationUsesSubmittedFilters}
          initialFilters={selection.filterDraft}
          initialMetadata={selection.metadata}
          buttons={selection.buttons}
          onButton={(source, selections, filters) => {
            if (!busy)
              void act('/runs/' + state!.id + '/reply', 'POST', {
                stepId: pending.stepId,
                action: 'selectionButton',
                source,
                selections,
                cancel: false,
                values: filters,
              });
          }}
          onLink={(source, row, filters, selections) => {
            if (!busy)
              void act('/runs/' + state!.id + '/reply', 'POST', {
                stepId: pending.stepId,
                action: 'selectionLink',
                source,
                selections,
                selection: { key: row.key, revision: row.revision },
                cancel: false,
                values: filters,
              });
          }}
          busy={busy}
          externalError={error || selection.actionError}
          outputNotice={outputNotice}
          onClose={() => {
            if (!busy) reply(true);
          }}
          onReturn={() => undefined}
          onFilterPrompt={(source, values) => {
            if (!busy)
              void act('/runs/' + state!.id + '/reply', 'POST', {
                stepId: pending.stepId,
                action: 'selectionPrompt',
                source,
                values,
              });
          }}
          onSelect={
            ['single', 'detail'].includes(
              selection.rowMode ?? xf100SelectionMode(selectionFunction),
            )
              ? select
              : undefined
          }
          onReturnNull={
            selection.allowNull ? () => reply(false, undefined, 'returnNull') : undefined
          }
          selected={selection.selected}
          message={selection.message}
          messageSeverity={selection.messageSeverity}
          onSelectRows={
            (selection.rowMode ?? xf100SelectionMode(selectionFunction)) === 'multiple'
              ? async (selections) => {
                  await act('/runs/' + state!.id + '/reply', 'POST', {
                    stepId: pending.stepId,
                    action: 'returnRows',
                    selections,
                    cancel: false,
                    values: {},
                  });
                }
              : undefined
          }
        />
      )}
      {pending && record && (
        <ExecutionRecord
          projectId={id}
          dialog={record}
          title={
            embedded && record.functionId === fn.id
              ? fn.name +
                { DISPLAY: 'を照会', EDIT: 'を編集', ADD: 'を登録', COPY: 'を複写' }[record.mode]
              : undefined
          }
          document={document}
          values={values}
          busy={busy}
          error={error}
          outputNotice={outputNotice}
          onChange={(update) => setValues((current) => update(current as RecordValues))}
          choiceItems={recordChoiceItems}
          onChoice={(source, index) =>
            setRecordChoiceItems((current) => ({ ...current, [source]: index }))
          }
          binaryReads={recordBinaryReads}
          onBinaryEdit={(source, companion) => {
            setBinaryInputs((current) =>
              current.includes(source) ? current : [...current, source],
            );
            if (companion)
              setRecordChoiceItems((current) => {
                if (!Object.hasOwn(current, companion)) return current;
                const next = { ...current };
                delete next[companion];
                return next;
              });
          }}
          onAction={(action, source) => reply(false, undefined, action, source)}
          onSelect={(action, source) => reply(false, undefined, action, source)}
          onControl={(action, source, choice) => reply(false, choice, action, source)}
          onClose={() => {
            if (!busy) reply(true);
          }}
        />
      )}
      {pending?.dialog.kind === 'headerRead' && (
        <ExecutionHeaderRead
          key={pending.stepId}
          dialog={pending.dialog}
          busy={busy}
          error={error}
          onReply={(cancel, choice, values = {}) => {
            if (!busy)
              void act('/runs/' + state!.id + '/reply', 'POST', {
                stepId: pending.stepId,
                cancel,
                choice,
                values,
              });
          }}
        />
      )}
      {pending?.dialog.kind === 'unloaded-after-catch' && (
        <Modal title={pending.dialog.title} busy={busy} onClose={() => reply(true)}>
          <Notice>{pending.dialog.diagnostic}</Notice>
          {(error || pending.dialog.message) && <Notice>{error || pending.dialog.message}</Notice>}
          {pending.dialog.tree && (
            <ExecutionHeaderTree
              tree={pending.dialog.tree}
              busy={busy}
              projectId={id}
              folder={document.attributes.ImageFileFolder ?? ''}
              navigate={(action, source) => reply(false, undefined, action, source)}
            />
          )}
          <div className="modal-actions">
            {pending.dialog.buttons.map((button) => (
              <button
                key={button.id}
                type="button"
                className="button secondary"
                disabled={busy || !button.enabled}
                onClick={() => reply(false, undefined, 'headerButton', button.id)}
              >
                {button.caption}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {pending && header && (
        <ExecutionHeader
          key={header.functionId + ':' + header.tab}
          id={id}
          document={document}
          dialog={header}
          busy={busy}
          error={error}
          outputNotice={outputNotice}
          onQuery={queryHeader}
          onPrompt={(source, values) => {
            if (!busy)
              void act('/runs/' + state!.id + '/reply', 'POST', {
                stepId: pending.stepId,
                action: 'headerPrompt',
                source,
                values,
              });
          }}
          onTab={(tab) => reply(false, undefined, 'headerTab', tab)}
          onTree={(action, source) => reply(false, undefined, action, source)}
          onButton={(button) => reply(false, undefined, 'headerButton', button)}
          onRow={(row) =>
            void act('/runs/' + state!.id + '/reply', 'POST', {
              stepId: pending!.stepId,
              cancel: false,
              action: 'headerRow',
              selection: { key: row.key, revision: row.revision },
              values,
            })
          }
          onLink={(row, source) =>
            void act('/runs/' + state!.id + '/reply', 'POST', {
              stepId: pending!.stepId,
              action: 'headerLink',
              source,
              selection: { key: row.key, revision: row.revision },
              values: {},
            })
          }
          onRows={() =>
            void act('/runs/' + state!.id + '/reply', 'POST', {
              stepId: pending!.stepId,
              cancel: false,
              action: 'headerRows',
              selections: [],
              values,
            })
          }
          onCheck={(row) =>
            void act('/runs/' + state!.id + '/reply', 'POST', {
              stepId: pending!.stepId,
              cancel: false,
              action: 'headerCheck',
              selection: { key: row.key, revision: row.revision },
              values,
            })
          }
          onClose={() => {
            if (!busy) reply(true);
          }}
        />
      )}
      {pending?.dialog.kind === 'checklist' && (
        <ExecutionCheckList
          key={pending.stepId}
          storageKey={`xtea-checklist:${id}:${state!.id}:${pending.stepId}`}
          dialog={pending.dialog}
          busy={busy}
          error={error}
          onReply={(cancel, checked) =>
            void act('/runs/' + state!.id + '/reply', 'POST', {
              stepId: pending.stepId,
              cancel,
              checked,
              values: {},
            })
          }
        />
      )}
      {pending?.dialog.kind === 'workspaceFile' && (
        <ExecutionWorkspaceFile
          key={pending.stepId}
          dialog={pending.dialog}
          busy={busy}
          error={error}
          onReply={(cancel, path) =>
            void act('/runs/' + state!.id + '/reply', 'POST', {
              stepId: pending.stepId,
              cancel,
              values: cancel ? {} : { path },
            })
          }
        />
      )}
      {pending?.dialog.kind === 'option' && (
        <ExecutionOption
          key={pending.stepId}
          dialog={pending.dialog}
          busy={busy}
          error={error}
          onReply={(cancel, choice) => reply(cancel, choice)}
        />
      )}
      {pending?.dialog.kind === 'input' && (
        <Modal
          title={pending.dialog.title}
          busy={busy}
          focusResetKey={pending.stepId}
          width={pending.dialog.kind === 'input' ? inputDialogWidth(pending.dialog) : undefined}
          onClose={() => {
            if (!busy) reply(true);
          }}
        >
          <RuntimeHelp />
          <div className="script-dialog">
            {pending.dialog.kind !== 'input' && <ExecutionMessage dialog={pending.dialog} />}
            {pending.dialog.kind === 'input' ? (
              <ExecutionInputDialog
                key={pending.stepId}
                dialog={pending.dialog}
                values={values}
                busy={busy}
                error={error}
                inputItems={inputItems}
                onChange={(key, value, index) => {
                  setValues((previous) => ({ ...previous, [key]: value }));
                  if (index !== undefined)
                    setInputItems((previous) => ({ ...previous, [key]: index }));
                }}
                onReply={() => reply(false)}
                onPrompt={(key) => reply(false, undefined, 'inputPrompt', key)}
                onChooseHost={(key) => async (input, signal) => {
                  const response = await fetcher(base + '/runs/' + state!.id + '/host-chooser', {
                    method: 'POST',
                    signal,
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ stepId: pending.stepId, field: key, ...input }),
                  });
                  const data = await response.json();
                  assertRuntimeFetchActive(fetcher);
                  if (!response.ok) throw new Error(data.error ?? 'Host chooser failed.');
                  return data;
                }}
              />
            ) : null}
            <button className="button subtle" disabled={busy} onClick={() => reply(true)}>
              キャンセル
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
  return (
    <RuntimeRenderScopeContext.Provider
      value={renderScope.role === 'runtime' ? { ...renderScope, runId: state?.id } : renderScope}
    >
      <RuntimeFocusProvider>
        <RuntimeTimerStopContext.Provider
          value={
            timerSchedule?.armed && pending?.dialog.kind !== 'timerConsole'
              ? () => void stopTimer()
              : undefined
          }
        >
          <RuntimeAncestorTimerStopContext.Provider
            value={
              pending?.dialog.kind !== 'timerConsole'
                ? (state?.suspendedTimers ?? []).map((timer) => ({
                    ...timer,
                    stop: () => void stopTimer(timer.generation),
                  }))
                : []
            }
          >
            {content}
          </RuntimeAncestorTimerStopContext.Provider>
        </RuntimeTimerStopContext.Provider>
      </RuntimeFocusProvider>
    </RuntimeRenderScopeContext.Provider>
  );
}
