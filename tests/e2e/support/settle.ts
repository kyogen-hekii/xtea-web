import { expect, test, type Locator, type Page } from '@playwright/test';

async function poll(page: Page, requireApp: boolean) {
  await page.waitForFunction(
    ({ token, requireApp }) => {
      const state = window as typeof window & {
        __xteaSettle?: { token: number; idle: number };
      };
      const pending = document.documentElement.dataset.xteaPending;
      if (pending === undefined && !requireApp) return true;
      const previous = state.__xteaSettle?.token === token ? state.__xteaSettle.idle : 0;
      state.__xteaSettle = { token, idle: pending === '0' ? previous + 1 : 0 };
      return state.__xteaSettle.idle >= 3;
    },
    { token: Math.random(), requireApp },
    { polling: 20 },
  );
}

/** The app publishes its outstanding requests, debounces and boot render on
 * <html data-xtea-pending>. Settled means present and zero on consecutive polls,
 * so a response whose consumer starts the next request is not mistaken for idle.
 * Polls use Playwright's own timers; a paused page clock must be advanced past
 * any pending debounce first. Bounded by the test timeout, never retried. */
export async function settled(page: Page) {
  await test.step('wait for the app to settle', () => poll(page, true), { box: true });
}

/** page.reload() resolves at the document load event, before bootstrap or run
 * recovery. Settle first so in-flight work (e.g. a debounced query) is not raced
 * by navigation, then settle the recovered document. */
export async function reloadSettled(page: Page) {
  await test.step(
    'reload and wait for the app to settle',
    async () => {
      await poll(page, false);
      await page.reload();
      await poll(page, true);
    },
    { box: true },
  );
}

/** locator.setInputFiles() fires change on a disabled input, e.g. inside a
 * <fieldset disabled> while its panel is still loading. Users can only choose
 * files on an enabled input, so wait for that first. */
export async function chooseFiles(target: Locator, files: Parameters<Locator['setInputFiles']>[0]) {
  await test.step(
    'choose files once the input is enabled',
    async () => {
      await expect(target).toBeEnabled();
      await target.setInputFiles(files);
    },
    { box: true },
  );
}

/** For a test that itself holds a bootstrap/recovery request to observe the
 * pre-recovery state: settle before navigating, then return at the load event.
 * The test releases its hold and waits for the recovered state explicitly. */
export async function reloadHeld(page: Page) {
  await test.step(
    'settle, then reload with recovery held by the test',
    async () => {
      await poll(page, false);
      await page.reload();
    },
    { box: true },
  );
}
