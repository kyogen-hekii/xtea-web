import type { Request } from '@playwright/test';

/** Reads may suspend; count the retained read action, not a particular transport URL. */
export function isRetainedQuery(request: Request) {
  if (request.method() !== 'POST') return false;
  const path = new URL(request.url()).pathname;
  return (
    /\/execute\/runs\/[^/]+\/query$/.test(path) ||
    (/\/execute\/runs\/[^/]+\/reply$/.test(path) &&
      request.postDataJSON()?.action === 'selectionQuery')
  );
}
