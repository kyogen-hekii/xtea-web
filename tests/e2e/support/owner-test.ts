import { test as base, type APIRequestContext } from '@playwright/test';
import { checkedTestOwnerState, loginTestOwner, ownerStatePath } from './owner-auth';

export * from '@playwright/test';

type OwnerState = Awaited<ReturnType<APIRequestContext['storageState']>>;
const emptyState: OwnerState = { cookies: [], origins: [] };

/** Keep one real login in the worker; the individual browser and API contexts
 * are still fresh. Tests that revoke an owner login must opt into a separate token. */
export const test = base.extend<
  { isolatedOwnerLogin: boolean },
  { workerOwnerState: (baseURL: string) => Promise<OwnerState> }
>({
  isolatedOwnerLogin: [false, { option: true }],
  workerOwnerState: [
    async ({ playwright }, use) => {
      let api: APIRequestContext | undefined;
      let origin: string | undefined;
      try {
        await use(async (baseURL) => {
          const nextOrigin = new URL(baseURL).origin;
          if (api && origin !== nextOrigin)
            throw Error('The worker owner login cannot be shared across servers.');
          if (!api) {
            // Playwright can default a new API context to the current test's
            // storage state. Never adopt that login (or the bootstrap cookie).
            api = await playwright.request.newContext({ baseURL, storageState: emptyState });
            origin = nextOrigin;
          }
          return checkedTestOwnerState(api, baseURL);
        });
      } finally {
        await api?.dispose();
      }
    },
    { scope: 'worker' },
  ],
  storageState: async (
    { storageState, baseURL, playwright, workerOwnerState, isolatedOwnerLogin },
    use,
  ) => {
    if (!baseURL || storageState !== ownerStatePath(baseURL)) return use(storageState);
    if (!isolatedOwnerLogin) return use(await workerOwnerState(baseURL));
    const api = await playwright.request.newContext({ baseURL, storageState: emptyState });
    let state: OwnerState;
    try {
      await loginTestOwner(api, baseURL);
      state = await api.storageState();
    } finally {
      await api.dispose();
    }
    await use(state);
  },
});
