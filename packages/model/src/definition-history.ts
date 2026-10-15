import type { ModelDocument } from './application';

export type DefinitionHistory = {
  past: ModelDocument[];
  present: ModelDocument;
  future: ModelDocument[];
  group?: string;
};
/** Session-only, document-local history. A focus session is one text-edit transaction. */
export function definitionHistory(document: ModelDocument): DefinitionHistory {
  return { past: [], present: structuredClone(document), future: [] };
}
export function recordDefinition(
  history: DefinitionHistory,
  document: ModelDocument,
  group?: string,
): DefinitionHistory {
  if (document.id !== history.present.id) throw new Error('History document mismatch');
  if (JSON.stringify(document) === JSON.stringify(history.present)) return history;
  return {
    past:
      group && group === history.group
        ? history.past
        : [...history.past, history.present].slice(-100),
    present: structuredClone(document),
    future: [],
    group,
  };
}
export function travelDefinition(
  history: DefinitionHistory,
  direction: 'undo' | 'redo',
): DefinitionHistory {
  const source = direction === 'undo' ? history.past : history.future;
  const present = source.at(-1);
  if (!present) return history;
  return direction === 'undo'
    ? { past: source.slice(0, -1), present, future: [...history.future, history.present] }
    : { past: [...history.past, history.present], present, future: source.slice(0, -1) };
}
