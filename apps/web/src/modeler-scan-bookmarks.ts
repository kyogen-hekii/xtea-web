import type { ScanAddress } from '@xtea/model';

export type ScanBookmark = { address: ScanAddress; missing?: boolean };
export type ScanBookmarks = Partial<Record<number, ScanBookmark>>;

export const scanBookmarkKey = (project: string, document: string) =>
  'xtea:modeler-scan:1:' + JSON.stringify([project, document]);

export function decodeScanBookmarks(raw: string | null): ScanBookmarks {
  try {
    const input: unknown = JSON.parse(raw ?? '{}');
    if (!input || typeof input !== 'object') return {};
    const result: ScanBookmarks = {};
    for (const [slot, bookmark] of Object.entries(input)) {
      if (!/^[1-9]$/.test(slot) || !bookmark || typeof bookmark !== 'object') continue;
      const { address, missing } = bookmark;
      if (!address || typeof address !== 'object') continue;
      const { collection, ids, attribute, native } = address;
      if (
        typeof collection !== 'string' ||
        typeof attribute !== 'string' ||
        typeof native !== 'string' ||
        !Array.isArray(ids) ||
        !ids.every((id) => typeof id === 'string')
      )
        continue;
      result[Number(slot)] = {
        address: { collection, ids, attribute, native },
        missing: missing === true,
      };
    }
    return result;
  } catch {
    return {};
  }
}

export function markMissingScanBookmarks(
  bookmarks: ScanBookmarks,
  usable: (address: ScanAddress) => boolean,
) {
  let next = bookmarks;
  for (const [slot, bookmark] of Object.entries(bookmarks)) {
    if (!bookmark || bookmark.missing || usable(bookmark.address)) continue;
    if (next === bookmarks) next = { ...bookmarks };
    next[Number(slot)] = { ...bookmark, missing: true };
  }
  return next;
}
