import type { ModelDocument } from './application';
import { caseInsensitiveSpans } from './modeler-search';

export type ModelerNameChange = {
  owner: { kind: 'table'; id: string } | { kind: 'field'; tableId: string; id: string };
  before: string;
  after: string;
  occurrences: number;
};
export type ModelerNamePreview = {
  documentId: string;
  snapshot: string;
  query: string;
  replacement: string;
  changes: ModelerNameChange[];
};

/** Only projected table/field display names; never mutate identifiers or sourceTree. */
export function previewModelerNameReplacement(
  document: ModelDocument,
  query: string,
  replacement: string,
): ModelerNamePreview | null {
  if (!query) return null;
  const changes: ModelerNameChange[] = [];
  const tableCounts = new Map<string, number>();
  for (const table of document.tables)
    tableCounts.set(table.id, (tableCounts.get(table.id) ?? 0) + 1);
  const replaceName = (owner: ModelerNameChange['owner'], before: string) => {
    let last = 0;
    const spans = caseInsensitiveSpans(before, query).filter(({ start, end }) => {
      if (start < last) return false;
      last = end;
      return true;
    });
    if (!spans.length) return true;
    let from = 0;
    let after = '';
    for (const { start, end } of spans) {
      after += before.slice(from, start) + replacement;
      from = end;
    }
    after += before.slice(from);
    // The persisted name schema allows 240 UTF-16 units. Do not introduce blank display names.
    if (!after.trim() || after.length > 240) return false;
    changes.push({ owner, before, after, occurrences: spans.length });
    return true;
  };
  for (const table of document.tables) {
    const fieldCounts = new Map<string, number>();
    for (const field of table.fields)
      fieldCounts.set(field.id, (fieldCounts.get(field.id) ?? 0) + 1);
    if (tableCounts.get(table.id) !== 1) {
      // Do not silently skip a matching ambiguous owner (including its children).
      if (
        caseInsensitiveSpans(table.name, query).length ||
        table.fields.some((field) => caseInsensitiveSpans(field.name, query).length)
      )
        return null;
      continue;
    }
    if (!replaceName({ kind: 'table', id: table.id }, table.name)) return null;
    for (const field of table.fields) {
      if (fieldCounts.get(field.id) !== 1) {
        if (caseInsensitiveSpans(field.name, query).length) return null;
        continue;
      }
      if (!replaceName({ kind: 'field', tableId: table.id, id: field.id }, field.name)) return null;
    }
  }
  return {
    documentId: document.id,
    snapshot: JSON.stringify(document),
    query,
    replacement,
    changes,
  };
}

/** Atomic, fail-closed confirmation against the full draft and original preview. */
export function applyModelerNameReplacement(
  document: ModelDocument,
  preview: ModelerNamePreview,
  query: string,
  replacement: string,
): ModelDocument | null {
  if (
    !preview.changes.length ||
    document.id !== preview.documentId ||
    JSON.stringify(document) !== preview.snapshot ||
    query !== preview.query ||
    replacement !== preview.replacement
  )
    return null;
  const current = previewModelerNameReplacement(document, query, replacement);
  if (!current || JSON.stringify(current.changes) !== JSON.stringify(preview.changes)) return null;
  const names = new Map(current.changes.map((row) => [JSON.stringify(row.owner), row.after]));
  return {
    ...document,
    tables: document.tables.map((table) => ({
      ...table,
      name: names.get(JSON.stringify({ kind: 'table', id: table.id })) ?? table.name,
      fields: table.fields.map((field) => ({
        ...field,
        name:
          names.get(JSON.stringify({ kind: 'field', tableId: table.id, id: field.id })) ??
          field.name,
      })),
    })),
  };
}
