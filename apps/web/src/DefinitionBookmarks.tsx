import { useEffect, useState } from 'react';
import { activityTimeout } from './activity';
import {
  clearBookmark,
  reconcileBookmarks,
  resolveBookmark,
  toggleBookmark,
  uniqueBookmarkOwner,
  type BookmarkSlots,
} from './definition-bookmarks';

/** Mount once per screen/document/import revision. Unmount destroys every slot and pending jump. */
export function DefinitionBookmarks({
  documentId,
  ownerIds,
  selectedId,
  busy,
  kind,
  onSelect,
  focusEditor,
}: {
  documentId: string;
  ownerIds: readonly string[];
  selectedId?: string;
  busy: boolean;
  kind: string;
  onSelect: (id: string) => void;
  focusEditor: () => HTMLElement | null;
}) {
  const [slots, setSlots] = useState<BookmarkSlots>({});
  const [pending, setPending] = useState<string>();
  const ownerKey = JSON.stringify(ownerIds);
  // Prune missing/ambiguous targets, including before a deleted ID can be reused on a later edit.
  const liveSlots = reconcileBookmarks(slots, documentId, ownerIds);
  useEffect(() => {
    if (liveSlots !== slots) setSlots(liveSlots);
  }, [liveSlots, slots]);
  useEffect(() => {
    if (!pending) return;
    if (busy || selectedId !== pending || !uniqueBookmarkOwner(pending, ownerIds)) {
      setPending(undefined);
      return;
    }
    const cancel = activityTimeout(() => {
      if (!busy && selectedId === pending && uniqueBookmarkOwner(pending, ownerIds)) {
        const editor = focusEditor();
        editor?.focus();
        editor?.scrollIntoView({ block: 'nearest' });
      }
      setPending((current) => (current === pending ? undefined : current));
    }, 40);
    return cancel;
    // ownerKey captures membership/order changes, not an unstable array allocation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, busy, selectedId, ownerKey, documentId]);
  return (
    <section className="definition-bookmarks" aria-label={`${kind}の一時しおり`}>
      <strong>一時しおり（1〜9）</strong>
      <p className="muted">
        {kind}のみ。選択中のノードに設定・解除。画面を離れると消去されます。その他のノードは未対応。
      </p>
      <div className="bookmark-slots">
        {Array.from({ length: 9 }, (_, index) => index + 1).map((slot) => {
          const target = liveSlots[slot];
          const id = resolveBookmark(liveSlots, slot, documentId, ownerIds);
          return (
            <div className="bookmark-slot" key={slot}>
              <span>
                {slot}: {id ?? '空'}
              </span>
              <button
                type="button"
                disabled={busy || !uniqueBookmarkOwner(selectedId, ownerIds)}
                aria-label={`しおり${slot}を設定・解除`}
                onClick={() =>
                  setSlots((current) =>
                    toggleBookmark(current, slot, documentId, selectedId, ownerIds),
                  )
                }
              >
                {target?.ownerId === selectedId ? '解除' : '設定'}
              </button>
              <button
                type="button"
                disabled={busy || !id}
                aria-label={`しおり${slot}へジャンプ`}
                onClick={() => {
                  const resolved = resolveBookmark(liveSlots, slot, documentId, ownerIds);
                  if (busy || !resolved) return;
                  onSelect(resolved);
                  setPending(resolved);
                }}
              >
                ジャンプ
              </button>
              <button
                type="button"
                disabled={busy || !id}
                aria-label={`しおり${slot}を消去`}
                onClick={() => setSlots((current) => clearBookmark(current, slot))}
              >
                消去
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
