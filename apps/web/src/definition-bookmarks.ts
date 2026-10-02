// Screen-local navigation only: neither definition nor storage contains bookmark data.
export type BookmarkTarget = { documentId: string; ownerId: string };
export type BookmarkSlots = Readonly<Partial<Record<number, BookmarkTarget>>>;

export function validBookmarkSlot(slot: number): boolean {
  return Number.isInteger(slot) && slot >= 1 && slot <= 9;
}

export function uniqueBookmarkOwner(id: string | undefined, ownerIds: readonly string[]): boolean {
  return !!id && ownerIds.filter((candidate) => candidate === id).length === 1;
}

export function toggleBookmark(
  slots: BookmarkSlots,
  slot: number,
  documentId: string,
  selectedId: string | undefined,
  ownerIds: readonly string[],
): BookmarkSlots {
  if (!validBookmarkSlot(slot) || !uniqueBookmarkOwner(selectedId, ownerIds)) return slots;
  const next = { ...slots };
  if (next[slot]?.documentId === documentId && next[slot]?.ownerId === selectedId)
    delete next[slot];
  else next[slot] = { documentId, ownerId: selectedId! };
  return next;
}

export function clearBookmark(slots: BookmarkSlots, slot: number): BookmarkSlots {
  if (!validBookmarkSlot(slot) || !slots[slot]) return slots;
  const next = { ...slots };
  delete next[slot];
  return next;
}

export function resolveBookmark(
  slots: BookmarkSlots,
  slot: number,
  documentId: string,
  ownerIds: readonly string[],
): string | undefined {
  if (!validBookmarkSlot(slot)) return;
  const target = slots[slot];
  return target?.documentId === documentId && uniqueBookmarkOwner(target.ownerId, ownerIds)
    ? target.ownerId
    : undefined;
}

export function reconcileBookmarks(
  slots: BookmarkSlots,
  documentId: string,
  ownerIds: readonly string[],
): BookmarkSlots {
  let result = slots;
  for (let slot = 1; slot <= 9; slot++) {
    if (slots[slot] && !resolveBookmark(slots, slot, documentId, ownerIds))
      result = clearBookmark(result, slot);
  }
  return result;
}
