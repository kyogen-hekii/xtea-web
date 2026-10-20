import { hc } from 'hono/client';
import type { AppType } from '@xtea/server/app';

import { runtimeFetch } from './runtime-fetch';

export const api = hc<AppType>('/', { fetch: runtimeFetch });
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}
type ResponseData<R extends { json: () => Promise<unknown> }> = Exclude<
  Awaited<ReturnType<R['json']>>,
  { error: string }
>;
export async function readResponse<R extends { ok: boolean; json: () => Promise<unknown> }>(
  response: R,
): Promise<ResponseData<R>> {
  const data = await response.json();
  if (!response.ok) {
    const error = data as { error?: string; fields?: Record<string, string> };
    throw new ApiError(error.error ?? '処理に失敗しました。もう一度お試しください。', error.fields);
  }
  return data as ResponseData<R>;
}
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '処理に失敗しました。もう一度お試しください。';
}
