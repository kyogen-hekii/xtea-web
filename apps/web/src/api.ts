import { hc } from 'hono/client';
import { createElement, useMemo, useRef, useState } from 'react';
import type { AppType } from '@xtea/server/app';

import { runtimeFetch } from './runtime-fetch';
import { useRuntimeFetch } from './RuntimeRenderScope';

export const api = hc<AppType>('/', { fetch: runtimeFetch });

/** Runtime-rendered shared controls retain their originating shell transport;
 * owner controls continue to use the original shared Hono client. */
export function useApi() {
  const fetcher = useRuntimeFetch();
  return useMemo(
    () => (fetcher === runtimeFetch ? api : hc<AppType>('/', { fetch: fetcher })),
    [fetcher],
  );
}
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}
export class ListClosedError extends ApiError {}
export class CheckpointConflictError extends ApiError {
  constructor(
    message: string,
    public readonly checkpointId: string,
  ) {
    super(message);
  }
}

type DirectListRoute = (typeof api.api.projects)[':id']['execute'][':functionId']['records'];
export function directListRequest(request: Parameters<DirectListRoute['$get']>[0], client = api) {
  const operation = crypto.randomUUID();
  return (retry?: CheckpointRetry) =>
    client.api.projects[':id'].execute[':functionId'].records
      .$get(request, { headers: workspaceAttemptHeaders('List', operation, retry) })
      .then(readResponse);
}

type ResponseData<R extends { json: () => Promise<unknown> }> = Exclude<
  Awaited<ReturnType<R['json']>>,
  { error: string }
>;
export async function readResponse<R extends { ok: boolean; json: () => Promise<unknown> }>(
  response: R,
): Promise<ResponseData<R>> {
  const data = await response.json();
  const error = data as {
    kind?: string;
    error?: string;
    message?: string;
    fields?: Record<string, string>;
  };
  if (error?.kind === 'closed' && typeof error.error === 'string')
    throw new ListClosedError(error.error);
  if (!response.ok) {
    const conflict = error?.kind === 'checkpoint-conflict' && checkpointConflict(error);
    if (conflict) throw new CheckpointConflictError(conflict.message, conflict.checkpointId);
    throw new ApiError(
      error?.error ?? '処理に失敗しました。もう一度お試しください。',
      error?.fields,
    );
  }
  return data as ResponseData<R>;
}
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '処理に失敗しました。もう一度お試しください。';
}

export type CheckpointConflict = { checkpointId: string; message: string };
export type CheckpointRetry = { checkpointId: string; retryId: string };

export function checkpointConflict(value: unknown): CheckpointConflict | undefined {
  if (!value || typeof value !== 'object') return;
  const { checkpointId, message, error } = value as Record<string, unknown>;
  const text = typeof message === 'string' ? message : error;
  if (
    typeof checkpointId === 'string' &&
    /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(checkpointId) &&
    typeof text === 'string'
  )
    return { checkpointId, message: text };
}

/** A new ID is for a deliberate request to resume a checkpoint, not the original
 * delivery. Keep this pair if the retry's response is lost. The host decides if
 * the exact operation and checkpoint may resume. */
export function checkpointRetry(conflict: CheckpointConflict): CheckpointRetry {
  return { checkpointId: conflict.checkpointId, retryId: crypto.randomUUID() };
}

export function workspaceAttemptHeaders(
  kind: 'Aggregate' | 'Record' | 'List',
  attempt: string,
  retry?: CheckpointRetry,
): Record<string, string> {
  const prefix = `X-Xtea-${kind}`;
  return {
    [`${prefix}-${kind === 'List' ? 'Operation' : 'Attempt'}`]: attempt,
    ...(retry && {
      [`${prefix}-Checkpoint`]: retry.checkpointId,
      [`${prefix}-Retry`]: retry.retryId,
    }),
  };
}

export function aggregateFrameHeaders(frameId?: string): Record<string, string> {
  return frameId ? { 'X-Xtea-Aggregate-Owner': frameId } : {};
}

type Recovery = {
  resume: () => Promise<void>;
  current: () => boolean;
};

/** The retry is scoped to the original request and its live screen generation. */
export function useWorkspaceReadRecovery() {
  const [recovery, setRecovery] = useState<Recovery>();
  const [retrying, setRetrying] = useState(false);
  const dispatching = useRef(false);
  const operation = useRef(0);
  const available = recovery?.current() ? recovery : undefined;

  async function run<T>(
    send: (retry?: CheckpointRetry) => Promise<T>,
    accept: (result: T) => void,
    refuse: (error: unknown) => void,
    isCurrent: () => boolean,
  ) {
    const generation = ++operation.current;
    const current = () => generation === operation.current && isCurrent();
    let retry: CheckpointRetry | undefined;
    async function deliver() {
      try {
        const value = await send(retry);
        if (!current()) return;
        setRecovery(undefined);
        accept(value);
      } catch (error) {
        if (!current()) return;
        if (error instanceof CheckpointConflictError) {
          retry = undefined;
          setRecovery({
            current,
            resume: async () => {
              retry ??= checkpointRetry(error);
              await deliver();
            },
          });
        } else if (error instanceof ListClosedError) {
          setRecovery(undefined);
        }
        refuse(error);
      }
    }
    setRecovery(undefined);
    await deliver();
  }

  return {
    run,
    retrying,
    button:
      available &&
      createElement(
        'button',
        {
          type: 'button',
          className: 'button secondary',
          disabled: retrying,
          onClick: async () => {
            if (dispatching.current || !available.current()) return;
            dispatching.current = true;
            setRetrying(true);
            try {
              await available.resume();
            } finally {
              dispatching.current = false;
              setRetrying(false);
            }
          },
        },
        '読取の再試行を要求',
      ),
  };
}
