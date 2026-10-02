import { describe, expect, it } from 'vitest';
import {
  clearBookmark,
  reconcileBookmarks,
  resolveBookmark,
  toggleBookmark,
  validBookmarkSlot,
} from './definition-bookmarks';

describe('screen-local bookmark identities', () => {
  it('only accepts slots 1–9 and unique selected owners; toggles and clears without mutating input', () => {
    const empty = {};
    for (const slot of [0, 10, -1, 1.5, NaN, Infinity]) {
      expect(validBookmarkSlot(slot)).toBe(false);
      expect(toggleBookmark(empty, slot, 'doc', 'a', ['a'])).toBe(empty);
      expect(clearBookmark(empty, slot)).toBe(empty);
      expect(resolveBookmark(empty, slot, 'doc', ['a'])).toBeUndefined();
    }
    expect(toggleBookmark(empty, 1, 'doc', 'a', ['a', 'a'])).toBe(empty);
    expect(toggleBookmark(empty, 1, 'doc', undefined, ['a'])).toBe(empty);
    const first = toggleBookmark(empty, 1, 'doc', 'a', ['a', 'b']);
    expect(first[1]).toEqual({ documentId: 'doc', ownerId: 'a' });
    expect(empty).toEqual({});
    const second = toggleBookmark(first, 2, 'doc', 'b', ['a', 'b']);
    expect(resolveBookmark(second, 1, 'doc', ['b', 'a'])).toBe('a');
    expect(toggleBookmark(second, 1, 'doc', 'a', ['b', 'a'])[1]).toBeUndefined();
    expect(clearBookmark(second, 2)[2]).toBeUndefined();
    expect(second[2]?.ownerId).toBe('b');
  });

  it('survives rename/reorder but prunes deleted or ambiguous IDs before reuse', () => {
    const slots = toggleBookmark({}, 9, 'doc', 'a', ['a', 'b']);
    expect(resolveBookmark(slots, 9, 'doc', ['b', 'a'])).toBe('a'); // names are not addresses
    expect(resolveBookmark(slots, 9, 'doc', ['b'])).toBeUndefined();
    const pruned = reconcileBookmarks(slots, 'doc', ['b']);
    expect(resolveBookmark(pruned, 9, 'doc', ['b', 'a'])).toBeUndefined();
    expect(resolveBookmark(slots, 9, 'doc', ['a', 'a'])).toBeUndefined();
    expect(reconcileBookmarks(slots, 'doc', ['a', 'a'])[9]).toBeUndefined();
  });

  it('never resolves same owner IDs in another document', () => {
    const slots = toggleBookmark({}, 4, 'one', 'shared', ['shared']);
    expect(resolveBookmark(slots, 4, 'two', ['shared'])).toBeUndefined();
    expect(reconcileBookmarks(slots, 'two', ['shared'])[4]).toBeUndefined();
  });
});
