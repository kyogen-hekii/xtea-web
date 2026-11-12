import { PDFArray, PDFDict, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { inspectO09Pdf } from './o09-output-inspection';
const name = (s: string) => PDFName.of(s);
const decoded = (s: PDFRawStream) => Buffer.from(decodePDFRawStream(s).decode());
function unicode(hex: string) {
  const b = Buffer.from(hex, 'hex');
  if (b.length % 2) throw Error('Odd UTF16 mapping');
  return b.swap16().toString('utf16le');
}
function literalBytes(token: string) {
  const bytes: number[] = [];
  for (let i = 1; i < token.length - 1; i++) {
    const ch = token[i]!;
    if (ch !== '\\') {
      bytes.push(ch.charCodeAt(0));
      continue;
    }
    const next = token[++i]!;
    if (next === '\r' || next === '\n') {
      if (next === '\r' && token[i + 1] === '\n') i++;
      continue;
    }
    if (/[0-7]/.test(next)) {
      let n = next;
      while (n.length < 3 && /[0-7]/.test(token[i + 1] ?? '')) n += token[++i];
      bytes.push(parseInt(n, 8));
    } else
      bytes.push(
        ({ n: 10, r: 13, t: 9, b: 8, f: 12 } as Record<string, number>)[next] ?? next.charCodeAt(0),
      );
  }
  return Buffer.from(bytes);
}
/** Delivered CMap only. Both bfchar and bounded numeric/array bfrange forms. */
function cmap(text: string) {
  const result = new Map<string, string>();
  for (const section of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const m of section[1]!.matchAll(/<([\da-f]+)>\s*<([\da-f]+)>/gi))
      result.set(m[1]!.toUpperCase(), unicode(m[2]!));
  for (const section of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
    for (const m of section[1]!.matchAll(
      /<([\da-f]+)>\s*<([\da-f]+)>\s*(<([\da-f]+)>|\[([^\]]+)\])/gi,
    )) {
      const lo = parseInt(m[1]!, 16),
        hi = parseInt(m[2]!, 16);
      if (hi - lo > 65536) throw Error('CMap range too large');
      const array = m[5] ? [...m[5].matchAll(/<([\da-f]+)>/gi)].map((v) => v[1]!) : undefined;
      for (let i = lo; i <= hi; i++) {
        const target = array
          ? array[i - lo]
          : (BigInt('0x' + m[4]!) + BigInt(i - lo)).toString(16).padStart(m[4]!.length, '0');
        if (!target) throw Error('Incomplete CMap range');
        result.set(i.toString(16).padStart(m[1]!.length, '0').toUpperCase(), unicode(target));
      }
    }
  return result;
}
/** This is an artifact reader, not a renderer/encoder. Glyph IDs are taken from actual
 * content and CIDToGIDMap; outlines are read from the actually embedded font bytes. */
export async function inspectO09Fonts(bytes: Uint8Array) {
  const base = await inspectO09Pdf(bytes),
    faces: string[] = [],
    glyphs: { text: string; outline: string; unitsPerEm: number }[] = [],
    texts: string[] = [];
  const streamOf = (dictionary: PDFDict | undefined, key: string) => {
    const reference = dictionary?.get(name(key));
    if (!reference) return undefined;
    const resolved = base.pdf.context.lookup(reference);
    if (!(resolved instanceof PDFRawStream)) throw Error('Expected PDF stream: ' + key);
    return resolved;
  };
  for (const [index, page] of base.pdf.getPages().entries()) {
    const resources = page.node.Resources()!.lookup(name('Font'), PDFDict),
      fonts = new Map<
        string,
        {
          map: Map<string, string>;
          font?: { unitsPerEm: number; getGlyph(id: number): { path: { toSVG(): string } } };
          gid?: Buffer;
          identity: boolean;
        }
      >();
    for (const [key, value] of resources.entries()) {
      const dictionary = base.pdf.context.lookup(value, PDFDict),
        face = dictionary.get(name('BaseFont'))?.toString() ?? '';
      faces.push(face.replace(/^\/(?:[A-Z]{6}\+)?/, ''));
      const toUnicode = streamOf(dictionary, 'ToUnicode'),
        map = toUnicode ? cmap(decoded(toUnicode).toString('latin1')) : new Map<string, string>();
      const descendants = dictionary.lookupMaybe(name('DescendantFonts'), PDFArray),
        descendant = descendants
          ? base.pdf.context.lookup(descendants.get(0), PDFDict)
          : dictionary;
      const descriptor = descendant.lookupMaybe(name('FontDescriptor'), PDFDict),
        fontStream = streamOf(descriptor, 'FontFile2') ?? streamOf(descriptor, 'FontFile3');
      const font = fontStream
        ? (fontkit.create(decoded(fontStream)) as unknown as {
            unitsPerEm: number;
            getGlyph(id: number): { path: { toSVG(): string } };
          })
        : undefined;
      const gidValue = descendant.get(name('CIDToGIDMap')),
        identity = gidValue?.toString() === '/Identity',
        gid = gidValue && !identity ? decoded(streamOf(descendant, 'CIDToGIDMap')!) : undefined;
      fonts.set(key.toString(), { map, font, gid, identity });
    }
    let active: ReturnType<typeof fonts.get>;
    for (const stream of base.pages[index]!.streams)
      for (const m of stream.matchAll(
        /(\/[^\s]+)\s+[\d.]+\s+Tf|<([\da-f]+)>\s*Tj|(\((?:[^()\\]|\\[\s\S])*\))\s*Tj/gi,
      )) {
        if (m[1]) {
          active = fonts.get(m[1]);
          continue;
        }
        const raw = m[2] ? Buffer.from(m[2], 'hex') : literalBytes(m[3]!);
        const hex = raw.toString('hex').toUpperCase();
        if (!active?.map.size) {
          texts.push(new TextDecoder('windows-1252').decode(raw));
          continue;
        }
        const lengths = [...new Set([...active.map.keys()].map((v) => v.length))].sort(
          (a, b) => b - a,
        );
        for (let offset = 0; offset < hex.length;) {
          const length = lengths.find((n) => active!.map.has(hex.slice(offset, offset + n)));
          if (!length) throw Error('Unmapped delivered glyph');
          const code = hex.slice(offset, offset + length),
            text = active.map.get(code)!;
          texts.push(text);
          const cid = parseInt(code, 16);
          if (active.font) {
            if (!active.identity && !active.gid) throw Error('Unknown CID/GID mapping');
            const gid = active.identity ? cid : active.gid!.readUInt16BE(cid * 2);
            glyphs.push({
              text,
              outline: active.font.getGlyph(gid).path.toSVG(),
              unitsPerEm: active.font.unitsPerEm,
            });
          }
          offset += length;
        }
      }
  }
  const streams = base.pages.flatMap((p) => p.streams).join('\n');
  return {
    ...base,
    text: texts.join(''),
    faces: [...new Set(faces)].sort(),
    glyphs,
    bold: faces.some((f) => /Bold/.test(f)) || /2\s+Tr\b/.test(streams),
    italic:
      faces.some((f) => /Oblique|Italic/.test(f)) ||
      /1\s+0\s+(?!0\s)[\d.]+\s+1\s+[-\d.]+\s+[-\d.]+\s+Tm/.test(streams),
    horizontalStrokes: [
      ...streams.matchAll(/([-\d.]+)\s+([-\d.]+)\s+m\s+([-\d.]+)\s+([-\d.]+)\s+l\s+S/g),
    ].filter((m) => m[2] === m[4] && m[1] !== m[3]).length,
  };
}
