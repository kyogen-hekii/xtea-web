import type { ModelDocument } from './application';
import {
  appendMaintenanceChanges,
  maintenanceChanges,
  type MaintenanceAction,
} from './maintenance-summary';

export type DefinitionHistory = {
  past: ModelDocument[];
  present: ModelDocument;
  future: ModelDocument[];
  group?: string;
  pastJournal: MaintenanceAction[][];
  journal: MaintenanceAction[];
  futureJournal: MaintenanceAction[][];
};
/** Add editor-only owner identities to pre-upgrade snapshots before the first Editor edit.
 * Match only unique source/business identities at this boundary, never mutable array positions.
 * Canonical history content and native provenance stay unchanged. */
export function identifyDefinitionHistory(
  history: DefinitionHistory,
  baseline: ModelDocument,
): DefinitionHistory {
  if (history.present.id !== baseline.id) throw new Error('History document mismatch');
  const identify = (document: ModelDocument): ModelDocument => ({
    ...document,
    functions: document.functions.map((fn) => {
      if (fn.editorIdentity) return fn;
      const matches = baseline.functions.filter((owner) =>
        fn.sourceNodeId ? owner.sourceNodeId === fn.sourceNodeId : owner.id === fn.id,
      );
      return matches.length === 1 && matches[0]!.editorIdentity
        ? { ...fn, editorIdentity: matches[0]!.editorIdentity }
        : fn;
    }),
  });
  return {
    ...history,
    past: history.past.map(identify),
    present: structuredClone(baseline),
    future: history.future.map(identify),
  };
}
/** Session-only, document-local history. A focus session is one text-edit transaction. */
export function definitionHistory(
  document: ModelDocument,
  journal: readonly MaintenanceAction[] = [],
): DefinitionHistory {
  return {
    past: [],
    present: structuredClone(document),
    future: [],
    pastJournal: [],
    journal: structuredClone([...journal]),
    futureJournal: [],
  };
}
/** Forward operation labels, including the owning node and compound-operation size. */
export function definitionOperationLabel(
  history: DefinitionHistory | undefined,
  direction: 'undo' | 'redo',
): string {
  if (!history) return '';
  const adjacent = (direction === 'undo' ? history.past : history.future).at(-1);
  if (!adjacent) return '';
  const changes =
    direction === 'undo'
      ? maintenanceChanges(adjacent, history.present)
      : maintenanceChanges(history.present, adjacent);
  const first = changes[0];
  return first
    ? `${first.label}の${first.action}${changes.length > 1 ? ` ほか${changes.length - 1}件` : ''}`
    : '定義属性の変更';
}
export function recordDefinition(
  history: DefinitionHistory,
  document: ModelDocument,
  group?: string,
): DefinitionHistory {
  if (document.id !== history.present.id) throw new Error('History document mismatch');
  if (JSON.stringify(document) === JSON.stringify(history.present)) return history;
  // Typing back to the focus baseline adds no undo step. Keep the native ordinary-edit
  // journal: unlike Undo, a manual reverse edit still occurred (M05).
  if (
    group &&
    group === history.group &&
    JSON.stringify(document) === JSON.stringify(history.past.at(-1))
  )
    return {
      past: history.past.slice(0, -1),
      present: structuredClone(document),
      future: [],
      pastJournal: history.pastJournal.slice(0, -1),
      journal: appendMaintenanceChanges(history.journal, history.present, document),
      futureJournal: [],
    };
  return {
    past:
      group && group === history.group
        ? history.past
        : [...history.past, history.present].slice(-100),
    present: structuredClone(document),
    future: [],
    group,
    pastJournal:
      group && group === history.group
        ? history.pastJournal
        : [...history.pastJournal, history.journal].slice(-100),
    journal: appendMaintenanceChanges(history.journal, history.present, document),
    futureJournal: [],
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
    ? {
        past: source.slice(0, -1),
        present,
        future: [...history.future, history.present],
        pastJournal: history.pastJournal.slice(0, -1),
        journal: history.pastJournal.at(-1) ?? [],
        futureJournal: [...history.futureJournal, history.journal],
      }
    : {
        past: [...history.past, history.present],
        present,
        future: source.slice(0, -1),
        pastJournal: [...history.pastJournal, history.journal],
        journal: history.futureJournal.at(-1) ?? [],
        futureJournal: history.futureJournal.slice(0, -1),
      };
}
