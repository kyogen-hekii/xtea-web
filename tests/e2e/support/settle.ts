import { expect, test, type Locator, type Page } from '@playwright/test';
import { timedBrowserStep } from './timed-step';

async function poll(page: Page, requireApp: boolean) {
  await page.waitForFunction(
    ({ token, requireApp }) => {
      const state = window as typeof window & {
        __xteaSettle?: { token: number; idle: number };
      };
      // During a navigation, such as an app-initiated reload after an import, the
      // document can briefly have no root element: keep polling instead of throwing.
      const root = document.documentElement;
      if (!root) return false;
      const pending = root.dataset.xteaPending;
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

/** A start may take longer than an assertion's five-second timeout, then open a
 * child that issues its own debounced query. Arm the real request before clicking,
 * and wait for both the start and subsequent app work before inspecting the child. */
export async function startAndSettle(trigger: Locator) {
  const page = trigger.page();
  await test.step('start retained execution and wait for its child', async () => {
    await Promise.all([
      page.waitForRequest((request) => {
        const url = new URL(request.url());
        return (
          request.method() === 'POST' &&
          url.origin === new URL(page.url()).origin &&
          /^\/api\/projects\/[^/]+\/execute\/[^/]+\/start$/.test(url.pathname)
        );
      }),
      trigger.click(),
    ]);
    await poll(page, true);
  });
}

/** page.reload() resolves at the document load event, before bootstrap or run
 * recovery. Settle first so in-flight work (e.g. a debounced query) is not raced
 * by navigation, then settle the recovered document. */
export async function reloadSettled(page: Page) {
  await test.step(
    'reload and wait for the app to settle',
    async () => {
      await timedBrowserStep('before reload', () => poll(page, false));
      await timedBrowserStep('reload through load', () => page.reload());
      await timedBrowserStep('bootstrap and recovery after load', () => poll(page, true));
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

/** locator.press(), pressSequentially() and focus() never wait for an enabled target:
 * focus() on a disabled or still-loading control is silently ignored, so the keys reach
 * whatever had focus. A key handler may also ignore input while a reply is pending.
 * Settle, require an enabled target, then act. */
async function ready(target: Locator) {
  await poll(target.page(), true);
  await expect(target).toBeEnabled();
}

export async function pressKey(
  target: Locator,
  key: string,
  options?: Parameters<Locator['press']>[1],
) {
  await test.step(
    `press ${key} once settled`,
    async () => {
      await ready(target);
      await target.press(key, options);
    },
    { box: true },
  );
}

export async function typeKeys(
  target: Locator,
  text: string,
  options?: Parameters<Locator['pressSequentially']>[1],
) {
  await test.step(
    'type once settled',
    async () => {
      await ready(target);
      await target.pressSequentially(text, options);
    },
    { box: true },
  );
}

export async function focusOn(target: Locator) {
  await test.step(
    'focus once settled',
    async () => {
      await ready(target);
      await target.focus();
      await expect(target).toBeFocused();
    },
    { box: true },
  );
}

/** page.keyboard sends keys to whatever has focus now; deferred focus restoration and
 * pending replies can still move or disable it. */
export async function pressFocused(
  page: Page,
  key: string,
  options?: Parameters<Page['keyboard']['press']>[1],
) {
  await test.step(
    `press ${key} on the focused element once settled`,
    async () => {
      await poll(page, true);
      await page.keyboard.press(key, options);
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
