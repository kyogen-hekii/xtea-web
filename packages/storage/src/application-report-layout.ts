type LayoutAtom = { text?: string; width: number; color?: string; chunk: object };

/** Effective Font AFTER Phrase.font.difference(chunk.font), iText Font:284–319. */
export type PhraseChunkFont = {
  baseFont: object | null;
  family: number;
  size: number;
  style: number;
  /** Canonical color value; null is distinct from an explicit black color. */
  color: string | null;
};
export type PhraseTextChunk = {
  content: string;
  font: PhraseChunkFont | null;
  /** Chunk.hasAttributes means nonnull, even for an empty map. */
  attributes?: Readonly<Record<string, unknown>> | null;
};
const nonblank = (text: string) =>
  // Java String.trim, not Unicode whitespace; NBSP is significant here.
  // eslint-disable-next-line no-control-regex -- native String.trim contract
  /[^\u0000-\u0020]/.test(text);

/** Phrase.addChunk:380–409. Equal attributes do NOT permit a merge: both
 * chunks must have no attributes. Undefined represents no previous Chunk
 * (including a non-Chunk predecessor); null incoming Font is an explicit OR.
 */
function mergeableMetadata(
  previous: PhraseTextChunk | undefined,
  incoming: PhraseTextChunk,
): boolean {
  if (!previous || incoming.attributes != null || previous.attributes != null) return false;
  const a = incoming.font,
    b = previous.font;
  return (
    a === null ||
    (b !== null &&
      (a.baseFont === null || a.baseFont === b.baseFont) &&
      a.family === b.family &&
      a.size === b.size &&
      a.style === b.style &&
      a.color === b.color)
  );
}
export function canMergePhraseChunks(
  previous: PhraseTextChunk | undefined,
  incoming: PhraseTextChunk,
): boolean {
  return (
    mergeableMetadata(previous, incoming) &&
    nonblank(previous!.content) &&
    nonblank(incoming.content)
  );
}

/** Assign stable identity BEFORE flattening tokens to glyphs. Successful append
 * retains the previous chunk/font. Its original nonblank content is a sufficient
 * cached witness for the concatenation's trim predicate, avoiding quadratic
 * string reconstruction. Absolute drawings must not call add/barrier at all.
 */
export class PhraseChunkSequence {
  private previous: PhraseTextChunk | undefined;
  private identity: object = {};
  private previousNonblank = false;
  add(incoming: PhraseTextChunk): object {
    const incomingNonblank = nonblank(incoming.content);
    if (
      !mergeableMetadata(this.previous, incoming) ||
      !this.previousNonblank ||
      !incomingNonblank
    ) {
      this.previous = incoming;
      this.previousNonblank = incomingNonblank;
      this.identity = {};
    }
    return this.identity;
  }
  barrier(): void {
    this.previous = undefined;
    this.previousNonblank = false;
  }
}

/** iText 2.1.7 DefaultSplitCharacter:79–94 (not a Unicode word-break algorithm). */
function splitCharacter(text: string) {
  const c = text.charCodeAt(0);
  return (
    c <= 0x20 ||
    c === 0x2d ||
    c === 0x2010 ||
    (c >= 0x2002 && c <= 0x200b) ||
    (c >= 0x2e80 && c < 0xd7a0) ||
    (c >= 0xf900 && c < 0xfb00) ||
    (c >= 0xfe30 && c < 0xfe50) ||
    (c >= 0xff61 && c < 0xffa0)
  );
}

/** PdfChunk.split/truncate + PdfLine.add + PdfDocument's overflow loop.
 * Explicit chunk identity comes from PhraseChunkSequence; glyph/color equality
 * alone must never erase a token boundary. Inline graphics are
 * indivisible chunks. A chunk without a split point moves off a populated line
 * before character truncation on an empty line. Offsets never enter widths.
 * Retains the existing explicit refusal for individual over-width glyphs/images.
 */
export function wrapReportAtoms<T extends LayoutAtom>(atoms: T[], width: number, blank: T): T[][] {
  const lines: T[][] = [[]];
  let used = 0;
  const nextLine = () => {
    lines.push([]);
    used = 0;
  };
  const append = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      lines.at(-1)!.push(atoms[i]!);
      used += atoms[i]!.width;
    }
  };
  const trimLastSpace = () => {
    const line = lines.at(-1)!;
    if (
      line.length > 1 &&
      line.at(-1)!.text === ' ' &&
      line.at(-2)!.text !== undefined &&
      line.at(-2)!.chunk === line.at(-1)!.chunk
    )
      used -= line.pop()!.width;
  };
  for (const atom of atoms)
    if (atom.width > width) throw new Error('PDF句に印字幅を超える文字・画像があります。');
  for (let start = 0; start < atoms.length;) {
    const first = atoms[start]!;
    if (first.text === undefined) {
      if (used + first.width > width && lines.at(-1)!.length) nextLine();
      append(start, start + 1);
      start++;
      continue;
    }
    let end = start + 1;
    while (
      end < atoms.length &&
      atoms[end]!.text !== undefined &&
      atoms[end]!.chunk === first.chunk
    )
      end++;
    let cursor = start;
    while (cursor < end) {
      let i = cursor,
        currentWidth = 0,
        split = -1,
        lastSpace = -1;
      for (; i < end; i++) {
        const atom = atoms[i]!;
        if (atom.text === '\n') break;
        currentWidth += atom.width;
        if (atom.text === ' ') lastSpace = i + 1;
        if (used + currentWidth > width) break;
        if (splitCharacter(atom.text!)) split = i + 1;
      }
      if (i === end) {
        append(cursor, end);
        break;
      }
      if (atoms[i]!.text === '\n') {
        if (i === cursor) {
          lines.at(-1)!.push({ ...blank, color: first.color, chunk: first.chunk });
          used += blank.width;
        } else append(cursor, i);
        cursor = i + 1;
      } else if (split >= 0) {
        // PdfChunk records a space even when that space itself overflows.
        split = Math.max(split, lastSpace);
        let trimmed = split;
        while (trimmed > cursor && [' ', '\t'].includes(atoms[trimmed - 1]!.text!)) trimmed--;
        if (
          trimmed === cursor &&
          !lines.at(-1)!.some((atom) => atom.text !== undefined || atom.width > 0)
        ) {
          // PdfLine.add:182–191: when split() trims an all-space prefix
          // to empty on an empty line, truncate the OVERFLOW on this same
          // line. Do not manufacture an extra blank line for that prefix.
          cursor = split;
          if (cursor === end) break;
          let stop = cursor,
            truncatedWidth = 0;
          while (stop < end && truncatedWidth + atoms[stop]!.width <= width) {
            truncatedWidth += atoms[stop]!.width;
            stop++;
          }
          stop = Math.max(cursor + 1, stop);
          append(cursor, stop);
          cursor = stop;
          if (cursor === end) break;
        } else {
          if (trimmed === cursor) trimLastSpace();
          append(cursor, trimmed);
          cursor = split;
        }
      } else if (lines.at(-1)!.some((atom) => atom.text !== undefined || atom.width > 0)) {
        // PdfLine trims one trailing space from the preceding text chunk.
        trimLastSpace();
      } else {
        // No split point on an empty line: truncate, without splitting a scalar.
        const stop = Math.max(cursor + 1, i);
        append(cursor, stop);
        cursor = stop;
      }
      nextLine();
      // PdfDocument:453–456 / PdfChunk.trimFirstSpace: remove ONE space only,
      // and never remove the sole remaining character.
      if (end - cursor > 1 && atoms[cursor]!.text === ' ') cursor++;
    }
    start = end;
  }
  if (lines.length > 1 && !lines.at(-1)!.length) lines.pop();
  return lines;
}
