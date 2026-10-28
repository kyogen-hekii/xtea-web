import { test as base } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { RuntimeSessionCleanup } from './runtime-session-cleanup';

export * from '@playwright/test';
/** Legacy browser scenarios use page.request to prepare/replay the primary tab's VM.
 * Make that ownership explicit. Additional tabs still acquire independent Web Locks identities;
 * tests targeting them must send their own tab header (see concurrency-recovery.spec.ts). */
export const test = base.extend<{
  runtimeTab: string;
  runtimeSessionCleanup: RuntimeSessionCleanup;
}>({
  runtimeSessionCleanup: [
    async ({ playwright, baseURL, runtimeTab }, use) => {
      if (!baseURL) throw Error('Runtime tests require their allocated server baseURL.');
      const cleanup = new RuntimeSessionCleanup(new URL(baseURL).origin, runtimeTab, true);
      try {
        await use(cleanup);
      } finally {
        await cleanup.finish(playwright);
      }
    },
    { auto: true },
  ],
  context: async ({ context, runtimeSessionCleanup }, use) => {
    await runtimeSessionCleanup.withBrowser(context, use);
  },
  request: async ({ request, runtimeSessionCleanup }, use) => {
    const unwatch = runtimeSessionCleanup.watchAPI(request);
    try {
      await use(request);
    } finally {
      unwatch();
    }
  },
  // eslint-disable-next-line no-empty-pattern -- Playwright requires destructured fixture arguments.
  runtimeTab: async ({}, use) => {
    await use(randomUUID());
  },
  // watchAPI supplies runtimeTab to page.request and the API fixture. Do not
  // put it in context-wide headers: Chromium would override a second page's
  // real runtimeFetch tab header and collapse distinct browser owners.
  page: async ({ page, runtimeTab }, use) => {
    await page.addInitScript((tab) => {
      if (!sessionStorage.getItem('xtea-runtime-tab'))
        sessionStorage.setItem('xtea-runtime-tab', tab);
    }, runtimeTab);
    await use(page);
  },
});
