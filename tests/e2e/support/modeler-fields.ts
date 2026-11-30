import type { Locator, Page } from '@playwright/test';

export function fieldEditorSummary(field: Locator) {
  // The field editor also contains the nested CRUD disclosure.
  return field.locator(':scope > summary');
}

export function fieldEditorSummaries(page: Page, name?: string) {
  const summaries = fieldEditorSummary(page.locator('.table-editor .field-definition'));
  return name === undefined
    ? summaries
    : summaries.filter({ has: page.getByText(name, { exact: true }) });
}
