import { expect, type Page } from '@playwright/test';

/** Use the fixture host, not the configured Playwright host, as the browser origin. */
export async function openBrowserJsonOrigin(page: Page, origin: string) {
  await page.setExtraHTTPHeaders({ Origin: origin });
  const response = await page.goto(origin + '/api/health');
  expect(response?.ok()).toBe(true);
}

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
