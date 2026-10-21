import { test as base } from '@playwright/test';
import { randomUUID } from 'node:crypto';

export * from '@playwright/test';
/** Legacy browser scenarios use page.request to prepare/replay the primary tab's VM.
 * Make that ownership explicit. Additional tabs still acquire independent Web Locks identities;
 * tests targeting them must send their own tab header (see concurrency-recovery.spec.ts). */
export const test = base.extend<{ runtimeTab: string }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires destructured fixture arguments.
  runtimeTab: async ({}, use) => {
    await use(randomUUID());
  },
  extraHTTPHeaders: async ({ extraHTTPHeaders, runtimeTab }, use) => {
    // APIRequestContext pools keep-alive sockets without transport retries. Test
    // traffic closes each connection so a server-idle close cannot race reuse.
    await use({ ...extraHTTPHeaders, Connection: 'close', 'X-Xtea-Tab': runtimeTab });
  },
  page: async ({ page, runtimeTab }, use) => {
    await page.addInitScript((tab) => {
      if (!sessionStorage.getItem('xtea-runtime-tab'))
        sessionStorage.setItem('xtea-runtime-tab', tab);
    }, runtimeTab);
    await use(page);
  },
});
