import { expect, type Page } from '@playwright/test';
import type { ExecutionState } from '@xtea/model';
import { setTimeout as delay } from 'node:timers/promises';
import { reloadSettled } from './settle';

/** Reload completion is the document load event, not application/VM recovery.
 * Keep network readiness separate from the unchanged enabled-control assertions. */
export async function reloadReportWait(page: Page, title: string) {
  const project = new URL(page.url()).hash.match(/^#\/projects\/([^/]+)\/run(?:$|\?)/)?.[1];
  expect(project).toBeTruthy();
  const base = '/api/projects/' + project;
  const active = await page.request.get(base + '/execute');
  expect(active.ok()).toBe(true);
  const previous = (await active.json()).execution as ExecutionState;
  expect(previous.status).toBe('waiting');
  expect(previous.pending?.dialog.title).toBe(title);
  const bootstrap = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' && new URL(response.url()).pathname === base,
  );
  const recovery = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      new URL(response.url()).pathname === base + '/execute/runs/' + previous.id,
  );
  await reloadSettled(page);
  expect((await bootstrap).ok()).toBe(true);
  const response = await recovery;
  expect(response.ok()).toBe(true);
  const restored = (await response.json()) as ExecutionState;
  expect(restored.status).toBe('waiting');
  expect(restored.id).toBe(previous.id);
  expect(restored.pending?.stepId).toBe(previous.pending?.stepId);
  expect(restored.pending?.dialog.title).toBe(title);
}

/** Fault injection: a pending bootstrap must not be mistaken for a missing VM.
 * Six seconds deliberately exceeds the unchanged five-second UI assertion budget. */
export async function delayNextReportBootstrap(page: Page, projectBase: string) {
  let requests = 0;
  await page.route(
    (url) => url.pathname === projectBase,
    async (route) => {
      requests++;
      const response = await route.fetch();
      await delay(6_000);
      if (!page.isClosed()) await route.fulfill({ response });
    },
    { times: 1 },
  );
  return () => requests;
}
