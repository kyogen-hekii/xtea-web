import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { settled } from './settle';

/** Read a records endpoint once, preserving its diagnostic on failure. API-only
 * callers can pass their request context; UI callers opt into settling first. */
export async function readRecords(
  source: Page | APIRequestContext,
  path: string,
  options: { settle?: boolean; headers?: Record<string, string> } = {},
) {
  const isPage = 'request' in source;
  if (options.settle) {
    if (!isPage) throw Error('Settling a records read requires a page');
    await settled(source);
  }
  const response = await (isPage ? source.request : source).get(path, {
    headers: options.headers,
  });
  expect(response.ok(), `GET ${path} (${response.status()}): ${await response.text()}`).toBe(true);
  return response.json();
}
