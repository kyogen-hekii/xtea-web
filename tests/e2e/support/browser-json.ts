import type { Page } from '@playwright/test';

/** Make a real same-origin browser request and retain the wire request for assertions. */
export async function browserJson(
  page: Page,
  url: string,
  method: 'POST' | 'PUT' | 'DELETE',
  headers: Record<string, string>,
  data: object,
) {
  const observed = page.waitForResponse(
    (response) => response.url() === url && response.request().method() === method,
  );
  await page.evaluate(
    ({ url, method, headers, data }) =>
      fetch(url, {
        method,
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      }).then((response) => response.text()),
    { url, method, headers, data },
  );
  return observed;
}
