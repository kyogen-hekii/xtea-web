import { expect, type Locator, type Page } from '@playwright/test';
import type { ApplicationDefinition } from '@xtea/model';
import { settled } from './settle';

export const longLabel = 'Long_unbroken_caption_'.repeat(8);
export async function installO08(page: Page, definition: ApplicationDefinition, apply = true) {
  const response = await page.request.post('/api/projects', {
    data: { name: 'O08 ' + longLabel.slice(0, 76) },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { project } = await response.json();
  const base = '/api/projects/' + project.id;
  for (const document of definition.documents)
    for (const table of document.tables)
      for (const field of table.fields)
        if (['CHAR', 'VARCHAR'].includes(field.type)) field.size = Math.max(field.size, 500);
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  if (apply)
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: definition.documents[0]!.id },
        })
      ).ok(),
    ).toBe(true);
  return { base, project };
}

/** Prove an operation is reachable, rather than only measuring document overflow. */
export async function operate(control: Locator) {
  await settled(control.page());
  await control.scrollIntoViewIfNeeded();
  await control.click({ trial: true });
  await expect(control).toBeInViewport();
  await control.click();
}
export async function fits(page: Page) {
  await settled(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const dialog = page.locator('dialog[open]').last();
  if (await dialog.count())
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}
