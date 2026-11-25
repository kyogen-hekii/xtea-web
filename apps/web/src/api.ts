import { hc } from 'hono/client';
import { useMemo } from 'react';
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

type ResponseData<R extends { json: () => Promise<unknown> }> = Exclude<
  Awaited<ReturnType<R['json']>>,
  { error: string }
>;
export async function readResponse<R extends { ok: boolean; json: () => Promise<unknown> }>(
  response: R,
): Promise<ResponseData<R>> {
  const data = await response.json();
  if (!response.ok) {
    const error = data as { kind?: string; error?: string; fields?: Record<string, string> };
    if (error.kind === 'closed' && typeof error.error === 'string')
      throw new ListClosedError(error.error);
    throw new ApiError(error.error ?? '処理に失敗しました。もう一度お試しください。', error.fields);
  }
  return data as ResponseData<R>;
}
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '処理に失敗しました。もう一度お試しください。';
}
