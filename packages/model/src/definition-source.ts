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
  if (!removed.size) return root;
  return {
    ...root,
    children: root.children.filter((child) => !removed.has(child.id)),
    content: root.content?.filter(
      (part) => typeof part === 'string' || !('nodeId' in part) || !removed.has(part.nodeId),
    ),
  };
}
