import { test as base } from '@playwright/test';
import { loginTestOwner, ownerStatePath } from './owner-auth';

export * from '@playwright/test';

/** Keep the provisioned account, not a login token, shared between tests.
 * The browser and API fixtures of one test share its login, and explicit
 * anonymous/alternate storage states remain unchanged. */
export const test = base.extend({
  storageState: async ({ storageState, baseURL, playwright }, use) => {
    if (!baseURL || storageState !== ownerStatePath(baseURL)) return use(storageState);
    const api = await playwright.request.newContext({ baseURL });
    const state = await (async () => {
      try {
        await loginTestOwner(api, baseURL);
        return await api.storageState();
      } finally {
        await api.dispose();
      }
    })();
    await use(state);
  },
});
