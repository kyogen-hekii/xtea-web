import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { AggregateAdditionState, ExecutionState, RecordValues } from '@xtea/model';
import { activityTimeout } from './activity';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import {
  acknowledgeDetachedRuntimeStart,
  assertRuntimeFetchActive,
  awaitRuntimeOperation,
  captureRuntimeAcknowledgement,
  confirmDetachedRuntimeStart,
  markDetachedRuntimeStart,
  requestDetachedRuntimeIntent,
  syncDetachedRuntimeMarker,
  runtimeFetch,
  runtimeMarkerKey,
  runtimeStartMarker,
  RuntimeRetirementBarrier,
  validRuntimeStartResponse,
} from './runtime-fetch';

/** Output delivery is independent of return/navigation handling. Embedded
 * callers can suppress MENU without swallowing a completed child's files. */
export const ExecutionOutputContext = createContext<(state: ExecutionState) => void>(() => {});

export type ExecutionStartPhase = 'idle' | 'pending' | 'uncertain';
type StartState = { phase: ExecutionStartPhase; owner?: object; detached?: boolean };
export type ExecutionStartGuard = StartState & {
  begin: (owner: object) => boolean;
  complete: (owner: object) => void;
  uncertain: (owner: object, onAcknowledged?: () => boolean | void) => void;
  detach: (owner: object) => void;
  acknowledge: (owner: object) => void;
  retirement?: RuntimeRetirementBarrier;
  fetch?: typeof fetch;
};

/** Synchronously reserve the shell before a start is sent. A detached owner
 * keeps its reservation, which the shell may acknowledge explicitly. */
export function useExecutionStartGuard(
  runtime = false,
  lifetime?: AbortSignal,
): ExecutionStartGuard {
  const current = useRef<StartState>({ phase: 'idle' });
  const [state, setState] = useState<StartState>(current.current);
  const acknowledgement = useRef<(() => boolean | void) | undefined>(undefined);
  const [retirement] = useState(() => (runtime ? new RuntimeRetirementBarrier() : undefined));
  const mounted = useRef(false);
  useLayoutEffect(() => {
    if (!retirement || !lifetime) return;
    const close = () => retirement.close();
    if (lifetime.aborted) close();
    else lifetime.addEventListener('abort', close, { once: true });
    return () => lifetime.removeEventListener('abort', close);
  }, [retirement, lifetime]);
  useEffect(() => {
    if (!retirement) return;
    mounted.current = true;
    return () => {
      mounted.current = false;
      activityTimeout(() => {
        if (!mounted.current) retirement.close();
      }, 0);
    };
  }, [retirement]);
  const begin = useCallback((owner: object) => {
    if (current.current.phase !== 'idle') return false;
    acknowledgement.current = undefined;
    current.current = { phase: 'pending', owner };
    setState(current.current);
    return true;
  }, []);
  const complete = useCallback((owner: object) => {
    if (current.current.owner !== owner) return;
    acknowledgement.current = undefined;
    current.current = { phase: 'idle' };
    setState(current.current);
  }, []);
  const uncertain = useCallback((owner: object, onAcknowledged?: () => boolean | void) => {
    if (current.current.owner !== owner) return;
    acknowledgement.current = onAcknowledged;
    current.current = { ...current.current, phase: 'uncertain' };
    setState(current.current);
  }, []);
  const detach = useCallback((owner: object) => {
    if (current.current.owner !== owner || current.current.phase === 'idle') return;
    current.current = { ...current.current, detached: true };
    setState(current.current);
  }, []);
  const acknowledge = useCallback((owner: object) => {
    if (current.current.owner !== owner || current.current.phase !== 'uncertain') return;
    if (acknowledgement.current?.() === false) return;
    acknowledgement.current = undefined;
    current.current = { phase: 'idle' };
    setState(current.current);
  }, []);
  return {
    ...state,
    begin,
    complete,
    uncertain,
    detach,
    acknowledge,
    ...(retirement ? { retirement } : {}),
  };
}

/** Recovery owners have no live request to finish their reservation. A real
 * departure detaches it without clearing uncertainty; StrictMode's immediate
 * effect replay does not count as an unmount. */
export function useExecutionRecoveryOwner(guard: ExecutionStartGuard): object {
  const owner = useRef({}).current;
  const activeDetach = useRef<ExecutionStartGuard['detach'] | undefined>(undefined);
  const detach = guard.detach;
  useEffect(() => {
    activeDetach.current = detach;
    return () => {
      if (activeDetach.current === detach) activeDetach.current = undefined;
      activityTimeout(() => {
        if (activeDetach.current !== detach) detach(owner);
      }, 0);
    };
  }, [detach, owner]);
  return owner;
}

export const ExecutionStartGuardContext = createContext<ExecutionStartGuard | undefined>(undefined);

/** Bind one component's cleanups to the session in which it first owned this
 * barrier, even if the component unmounts after a later session has started. */
export function useRetirementGeneration(retirement?: RuntimeRetirementBarrier) {
  const binding = useRef<{ barrier: RuntimeRetirementBarrier; generation: number } | undefined>(
    undefined,
  );
  if (retirement && binding.current?.barrier !== retirement)
    binding.current = { barrier: retirement, generation: retirement.sessionGeneration };
  return binding.current?.barrier === retirement ? binding.current?.generation : undefined;
}

/** The application shell handles MENU only after the entire invocation completes. */
export const ExecutionReturnContext = createContext<(state: ExecutionState) => boolean>(
  () => false,
);

const aggregateIdentity = (key: RecordValues) =>
  JSON.stringify(Object.entries(key).sort(([a], [b]) => a.localeCompare(b)));

/** A restored, non-retained XF310 owns its detached CALL_TO_ADD start before
 * the server can return the child ID. Retained parents and owners do not use
 * this coordinator; their existing execution/cleanup paths remain unchanged. */
export function useRuntimeDetachedAggregate({
  enabled,
  project,
  functionId,
  key,
  onChildStarting,
  onChildStarted,
}: {
  enabled: boolean;
  project: string;
  functionId: string;
  key: RecordValues;
  onChildStarting?: () => void;
  onChildStarted?: () => void;
}) {
  const guard = useContext(ExecutionStartGuardContext);
  const scope = useContext(RuntimeRenderScopeContext);
  const fetcher = scope.role === 'runtime' ? (scope.fetch ?? runtimeFetch) : runtimeFetch;
  const retirement = enabled ? guard?.retirement : undefined;
  const retirementGeneration = useRetirementGeneration(retirement);
  const owner = useRef({}).current;
  const mounted = useRef(false);
  const child = useRef<ExecutionState | undefined>(undefined);
  const unresolved = useRef(false);
  const acknowledgedAttempt = useRef<string | undefined>(undefined);
  const attempt = useRef<
    { controller: AbortController; done: Promise<void>; dispatched: boolean } | undefined
  >(undefined);
  const onStarted = useRef(onChildStarted);
  onStarted.current = onChildStarted;
  const keyIdentity = aggregateIdentity(key);
  const uncertain = !!enabled && guard?.phase === 'uncertain' && guard.owner === owner;
  const observe = useCallback(
    (state?: ExecutionState) => {
      if (enabled) child.current = state;
    },
    [enabled],
  );
  useEffect(() => {
    if (!enabled) return;
    mounted.current = true;
    return () => {
      mounted.current = false;
      activityTimeout(() => {
        if (!mounted.current) guard?.detach(owner);
      }, 0);
      if (
        !attempt.current &&
        !unresolved.current &&
        !['running', 'waiting'].includes(child.current?.status ?? '')
      )
        return;
      try {
        retirement?.retire(
          async (signal) => {
            if (mounted.current) return; // StrictMode's effect replay is not departure.
            guard?.detach(owner);
            const pending = attempt.current;
            if (pending) {
              try {
                await awaitRuntimeOperation(pending.done, signal);
              } catch (error) {
                if (pending.dispatched) unresolved.current = true;
                pending.controller.abort();
                throw error;
              }
            }
            if (signal.aborted) throw Error('前の子処理を終了できませんでした。');
            if (unresolved.current)
              throw Error(
                '前の子処理の起動結果を確認できません。画面を再読み込みし「前のセッションを確認」を押してください。',
              );
            const run = child.current;
            if (!run || !['running', 'waiting'].includes(run.status)) return;
            const response = await awaitRuntimeOperation(
              fetcher(
                `/api/projects/${encodeURIComponent(project)}/execute/runs/${encodeURIComponent(run.id)}`,
                {
                  method: 'DELETE',
                  headers: { 'Content-Type': 'application/json' },
                  body: '{}',
                  signal,
                },
              ),
              signal,
            );
            if (signal.aborted) throw Error('前の子処理を終了できませんでした。');
            const result: unknown = await awaitRuntimeOperation(response.json(), signal);
            if (signal.aborted) throw Error('前の子処理を終了できませんでした。');
            if (
              !response.ok ||
              !result ||
              typeof result !== 'object' ||
              !('id' in result) ||
              result.id !== run.id ||
              !('status' in result) ||
              !['completed', 'failed', 'cancelled'].includes(String(result.status))
            )
              throw Error('前の子処理の終了を確認できませんでした。');
          },
          {
            generation: retirementGeneration,
            canEndSession: () => !unresolved.current && !attempt.current,
          },
        );
      } catch {
        guard?.detach(owner);
      }
    };
    // Guard methods, retirement and fetcher are stable for an authenticated shell.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, retirement, guard?.detach, owner, project, functionId, fetcher]);

  async function start(
    send: (signal: AbortSignal, attemptId: string) => Promise<AggregateAdditionState>,
  ) {
    if (!enabled || !guard || !retirement) throw Error('子処理を安全に起動できません。');
    if (!guard.begin(owner)) throw Error('前の起動結果を確認してください。');
    let finish!: () => void;
    const current = {
      controller: new AbortController(),
      done: new Promise<void>((resolve) => (finish = resolve)),
      dispatched: false,
    };
    attempt.current = current;
    const signal = current.controller.signal;
    let intentRequested = false;
    let marker: string | undefined;
    try {
      onChildStarting?.();
      await awaitRuntimeOperation(retirement.wait(), signal);
      retirement.ensureActive();
      assertRuntimeFetchActive(fetcher);
      if (signal.aborted || !mounted.current) throw Error('子処理は送信されませんでした。');
      const requestId = crypto.randomUUID();
      intentRequested = true;
      const intent = await requestDetachedRuntimeIntent(
        project,
        fetcher,
        requestId,
        functionId,
        signal,
      );
      retirement.ensureActive();
      assertRuntimeFetchActive(fetcher);
      if (signal.aborted || !mounted.current) throw Error('子処理は送信されませんでした。');
      acknowledgedAttempt.current = intent.attemptId;
      marker = runtimeStartMarker(requestId);
      const markerKey = runtimeMarkerKey(project, fetcher);
      sessionStorage.setItem(markerKey, marker);
      let detachedMarker: string;
      try {
        detachedMarker = markDetachedRuntimeStart(project, fetcher, intent);
      } catch (error) {
        if (sessionStorage.getItem(markerKey) === marker) sessionStorage.removeItem(markerKey);
        throw error;
      }
      current.dispatched = true;
      const result = await awaitRuntimeOperation(send(signal, intent.attemptId), signal);
      if (signal.aborted) throw Error('通信を中止しました。');
      assertRuntimeFetchActive(fetcher);
      const run = result?.child;
      if (
        !run ||
        !validRuntimeStartResponse(run, run.functionId) ||
        run.aggregateOwner?.functionId !== functionId ||
        aggregateIdentity(run.aggregateOwner.key) !== keyIdentity
      )
        throw Error('子処理の起動結果を確認できません。');
      child.current = run;
      unresolved.current = false;
      if (sessionStorage.getItem(markerKey) !== marker)
        throw Error(
          '子処理の保存状況が変更されました。再読み込みして前のセッションを確認してください。',
        );
      await confirmDetachedRuntimeStart(project, detachedMarker, fetcher, intent, run.id, signal);
      if (signal.aborted || sessionStorage.getItem(markerKey) !== marker)
        throw Error(
          '子処理の保存状況が変更されました。再読み込みして前のセッションを確認してください。',
        );
      if (run.status === 'completed') sessionStorage.removeItem(markerKey);
      else sessionStorage.setItem(markerKey, run.id);
      if (mounted.current) onStarted.current?.();
      guard.complete(owner);
      return result;
    } catch (error) {
      if (!current.dispatched) {
        guard.complete(owner);
        if (
          intentRequested &&
          !signal.aborted &&
          mounted.current &&
          !(error instanceof Error && error.message.includes('管理者がサーバーを再起動'))
        )
          throw Error(
            '子処理の起動準備を確認できません。画面を再読み込みして前のセッションを確認してください。',
          );
      } else {
        unresolved.current = true;
        retirement.markStartUncertain(owner, retirementGeneration);
        const acknowledge = captureRuntimeAcknowledgement(project, marker ?? null, fetcher);
        guard.uncertain(owner, () => {
          try {
            retirement.ensureActive();
          } catch {
            return false;
          }
          if (!acknowledge()) return false;
          // Acknowledging possible commits does not prove that an unknown child
          // was disposed. An explicit retry must still fail until recovery/end.
          retirement.retire(
            async (signal) => {
              if (signal.aborted || unresolved.current)
                throw Error(
                  '前の子処理の起動結果を確認できません。画面を再読み込みし「前のセッションを確認」を押してください。',
                );
            },
            {
              generation: retirementGeneration,
              canEndSession: () => !unresolved.current,
            },
          );
          return true;
        });
        if (!mounted.current) guard.detach(owner);
      }
      throw error;
    } finally {
      if (attempt.current === current) attempt.current = undefined;
      finish();
    }
  }
  return {
    start,
    observe,
    isMounted: () => mounted.current,
    uncertain,
    acknowledge: async () => {
      // The registry records explicit acknowledgement, but retains the row
      // and the fail-closed retirement until disposition is proven.
      const { marker } = await syncDetachedRuntimeMarker(project, fetcher);
      if (marker?.intent) {
        if (marker.intent.attemptId !== acknowledgedAttempt.current)
          throw Error('前の処理が変わりました。再読み込みして前のセッションを確認してください。');
        await acknowledgeDetachedRuntimeStart(project, fetcher, marker);
      }
      guard?.acknowledge(owner);
    },
  };
}
