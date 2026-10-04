import type { ModelDocument } from './application';
import { caseInsensitiveSpans } from './modeler-search';

export type NameReplacement = {
  owner: { kind: 'function' | 'menu' | 'system' | 'subsystem'; id: string };
  order: number;
  before: string;
  after: string;
  occurrences: number;
};
export type NameReplacementPreview = {
  documentId: string;
  /** Full draft snapshot, including unknown attributes; any change invalidates confirmation. */
  snapshot: string;
  query: string;
  replacement: string;
  changes: NameReplacement[];
};

/** Literal, case-insensitive name-only replacement in the current runtime document. */
export function previewDefinitionNameReplacement(
  document: ModelDocument,
  query: string,
  replacement: string,
): NameReplacementPreview | null {
  if (document.kind !== 'runtime' || !query) return null;
  const changes: NameReplacement[] = [];
  for (const kind of ['system', 'subsystem', 'function', 'menu'] as const) {
    const owners =
      kind === 'system'
        ? [document]
        : kind === 'subsystem'
          ? document.groups
          : kind === 'function'
            ? document.functions
            : document.menus;
    const counts = new Map<string, number>();
    for (const owner of owners) counts.set(owner.id, (counts.get(owner.id) ?? 0) + 1);
    owners.forEach((owner, order) => {
      // An ID must identify exactly one owner; ambiguous owners never enter a preview.
      if (counts.get(owner.id) !== 1) return;
      // Folding may map distinct hits back to overlapping original scalars (İ → i + ◌̇).
      // Replacement alone takes leftmost nonoverlapping source spans; read-only search stays unchanged.
      let acceptedEnd = 0;
      const spans = caseInsensitiveSpans(owner.name, query).filter(({ start, end }) => {
        if (start < acceptedEnd) return false;
        acceptedEnd = end;
        return true;
      });
      if (!spans.length) return;
      let from = 0;
      let after = '';
      for (const { start, end } of spans) {
        after += owner.name.slice(from, start) + replacement;
        from = end;
      }
      after += owner.name.slice(from);
      changes.push({
        owner: { kind, id: owner.id },
        order,
        before: owner.name,
        after,
        occurrences: spans.length,
      });
    });
  }
  return {
    documentId: document.id,
    snapshot: JSON.stringify(document),
    query,
    replacement,
    changes,
  };
}

/** All-or-nothing: reject stale draft, query, replacement or ambiguous targets without modifying input. */
export function applyDefinitionNameReplacement(
  document: ModelDocument,
  preview: NameReplacementPreview,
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
  const current = previewDefinitionNameReplacement(document, query, replacement);
  if (!current || JSON.stringify(current.changes) !== JSON.stringify(preview.changes)) return null;
  const functions = new Map(
    preview.changes
      .filter((row) => row.owner.kind === 'function')
      .map((row) => [row.owner.id, row.after]),
  );
  const menus = new Map(
    preview.changes
      .filter((row) => row.owner.kind === 'menu')
      .map((row) => [row.owner.id, row.after]),
  );
  const system = preview.changes.find((row) => row.owner.kind === 'system');
  const groups = new Map(
    preview.changes
      .filter((row) => row.owner.kind === 'subsystem')
      .map((row) => [row.owner.id, row.after]),
  );
  return {
    ...document,
    ...(system
      ? { name: system.after, attributes: { ...document.attributes, Name: system.after } }
      : {}),
    groups: document.groups.map((group) =>
      groups.has(group.id) ? { ...group, name: groups.get(group.id)! } : group,
    ),
    diagrams: document.diagrams.map((diagram) =>
      groups.has(diagram.id)
        ? {
            ...diagram,
            name: groups.get(diagram.id)!,
            attributes: { ...diagram.attributes, Name: groups.get(diagram.id)! },
          }
        : diagram,
    ),
    functions: document.functions.map((fn) =>
      functions.has(fn.id) ? { ...fn, name: functions.get(fn.id)! } : fn,
    ),
    menus: document.menus.map((menu) =>
      menus.has(menu.id) ? { ...menu, name: menus.get(menu.id)! } : menu,
    ),
  };
}
