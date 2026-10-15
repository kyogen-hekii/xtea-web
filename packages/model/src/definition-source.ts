import type { ModelDocument } from './application';
import type { XmlNode } from './legacy';

const collections = ['tables', 'functions', 'menus', 'groups'] as const;
/** Prepare a same-document user edit before recording history, journaling or publishing the draft.
 * Keep native provenance and both inputs intact; return next unchanged if already prepared.
 * Persist only explicitly deleted, known canonical owners, never infer unknown deletions.
 * Do not call for snapshot replay, project/document replacement or import boundaries. */
export function recordDeletedDefinitionSources(
  before: ModelDocument,
  next: ModelDocument,
): ModelDocument {
  if (before.id !== next.id) throw new Error('Definition source document mismatch');
  const removed = new Set(before.deletedDefinitionSources?.ownerIds ?? []);
  for (const collection of collections) {
    for (const owner of before[collection]) {
      if (
        owner.sourceNodeId &&
        !next[collection].some((entry) => entry.sourceNodeId === owner.sourceNodeId)
      )
        removed.add(owner.sourceNodeId);
    }
  }
  if (!removed.size) return next;
  const ownerIds = [...removed];
  if (
    next.deletedDefinitionSources?.ownerIds.length === ownerIds.length &&
    next.deletedDefinitionSources.ownerIds.every((id, index) => id === ownerIds[index])
  )
    return next;
  return { ...next, deletedDefinitionSources: { format: 1, ownerIds } };
}
/** An ephemeral view for editable native nodes and dependency checks, never for persistence.
 * Live canonical provenance wins even if an older/imported deletion marker is stale. */
export function liveDefinitionSourceTree(document: ModelDocument, root: XmlNode): XmlNode {
  const removed = new Set(document.deletedDefinitionSources?.ownerIds ?? []);
  for (const collection of collections)
    for (const owner of document[collection])
      if (owner.sourceNodeId) removed.delete(owner.sourceNodeId);
  // E11 projects print phrases. Their canonical collection owns deletion and
  // attributes; stale native FontID references must not survive in the live view.
  // Retain every unknown descendant of a surviving phrase and never mutate provenance.
  const children = root.children
    .filter((child) => !removed.has(child.id))
    .map((child) => {
      const fn = document.functions.find((owner) => owner.sourceNodeId === child.id);
      if (!fn || fn.phrases === undefined) return child;
      const phrases = new Map(fn.phrases.map((phrase) => [phrase.sourceNodeId, phrase]));
      const removedPhrases = new Set(
        child.children
          .filter((node) => ['Phrase', 'HeaderPhrase'].includes(node.name) && !phrases.has(node.id))
          .map((node) => node.id),
      );
      return {
        ...child,
        children: child.children
          .filter((node) => !removedPhrases.has(node.id))
          .map((node) => {
            const phrase = ['Phrase', 'HeaderPhrase'].includes(node.name)
              ? phrases.get(node.id)
              : undefined;
            return phrase ? { ...node, attributes: { ...phrase.attributes } } : node;
          }),
        content: child.content?.filter(
          (part) =>
            typeof part === 'string' || !('nodeId' in part) || !removedPhrases.has(part.nodeId),
        ),
      };
    });
  return {
    ...root,
    children,
    content: root.content?.filter(
      (part) => typeof part === 'string' || !('nodeId' in part) || !removed.has(part.nodeId),
    ),
  };
}
