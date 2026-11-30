const esc = 0x1b;
let jis: Map<string, number> | undefined;

function repertoire() {
  if (jis) return jis;
  const decoder = new TextDecoder('iso-2022-jp', { fatal: true });
  const bytes = Uint8Array.of(esc, 0x24, 0x42, 0, 0, esc, 0x28, 0x42);
  const result = new Map<string, number>();
  for (let lead = 0x21; lead <= 0x7e; lead++) {
    for (let trail = 0x21; trail <= 0x7e; trail++) {
      bytes[3] = lead;
      bytes[4] = trail;
      try {
        const char = decoder.decode(bytes);
        if ([...char].length === 1 && !result.has(char)) result.set(char, (lead << 8) | trail);
      } catch {
        // Unassigned JIS position.
      }
    }
  }
  return (jis = result);
}

/** ASCII, JIS X 0201 Roman, and JIS X 0208. No replacement or transliteration. */
export function encodeIso2022Jp(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length * 5 + 3);
  let end = 0;
  let mode: 'ascii' | 'roman' | 'jis' = 'ascii';
  const switchTo = (next: typeof mode) => {
    if (mode === next) return;
    bytes[end++] = esc;
    bytes[end++] = next === 'jis' ? 0x24 : 0x28;
    bytes[end++] = next === 'roman' ? 0x4a : 0x42;
    mode = next;
  };
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code <= 0x7f && code !== esc && code !== 0x0e && code !== 0x0f) {
      switchTo('ascii');
      bytes[end++] = code;
    } else if (char === '¥' || char === '‾') {
      switchTo('roman');
      bytes[end++] = char === '¥' ? 0x5c : 0x7e;
    } else {
      const pair = repertoire().get(char);
      if (pair === undefined)
        throw new Error(
          'Edited text cannot be represented in the original ISO-2022-JP encoding; export UTF-8 instead',
        );
      switchTo('jis');
      bytes[end++] = pair >> 8;
      bytes[end++] = pair & 0xff;
    }
  }
  switchTo('ascii');
  return bytes.subarray(0, end);
}
