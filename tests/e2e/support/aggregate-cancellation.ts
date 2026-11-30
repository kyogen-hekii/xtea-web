import type { ExecutionState } from '@xtea/model';
import { expect, type Response } from '@playwright/test';
import { reloadSettled } from './settle';

/** Nonempty XF310 cancelWithMessage waits for acknowledgment before the rule resumes. */
export async function acknowledgeAggregateCancellation(
  noticeResponse: Response,
  message: string,
  { reload = false } = {},
): Promise<Response> {
  expect(noticeResponse.ok()).toBe(true);
  const state: ExecutionState = await noticeResponse.json();
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog).toMatchObject({ kind: 'option', title: 'お知らせ', message });
  const page = noticeResponse.frame().page();
  const notice = page.getByRole('dialog', { name: 'お知らせ', exact: true });
  await expect(notice).toContainText(message);
  if (reload) {
    await reloadSettled(page);
    await expect(notice).toContainText(message);
  }
  const acknowledged = page.waitForResponse(
    (response) =>
      response.url() === noticeResponse.url() &&
      response.request().method() === 'POST' &&
      response.request().postDataJSON().stepId === state.pending!.stepId,
  );
  await notice.getByRole('button', { name: 'OK', exact: true }).click();
  const response = await acknowledged;
  expect(response.ok()).toBe(true);
  return response;
}
