/** Independent delivered-content reader. Baseline geometry, not Tj/TJ token
 * boundaries, defines a line. This does not lay out text or estimate glyph widths. */
type Matrix = readonly [number, number, number, number, number, number];
type Token = number | string | { bytes: Buffer } | Token[];
const identity: Matrix = [1, 0, 0, 1, 0, 0];
function multiply(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}
function tokens(source: string): Token[] {
  let i = 0;
  const read = (array = false): Token[] => {
    const result: Token[] = [];
    while (i < source.length) {
      const c = source[i]!;
      if (/\s/.test(c)) {
        i++;
        continue;
      }
      if (c === '%') {
        while (i < source.length && !/[\r\n]/.test(source[i]!)) i++;
        continue;
      }
      if (c === ']') {
        if (!array) throw Error('Unbalanced PDF array');
        i++;
        return result;
      }
      if (c === '[') {
        i++;
        result.push(read(true));
        continue;
      }
      if (c === '(') {
        i++;
        let depth = 1;
        const bytes: number[] = [];
        while (i < source.length && depth) {
          const char = source[i++]!;
          if (char === '\\') {
            const next = source[i++];
            if (next == null) throw Error('Truncated PDF escape');
            if (/[\r\n]/.test(next)) {
              if (next === '\r' && source[i] === '\n') i++;
              continue;
            }
            if (/[0-7]/.test(next)) {
              let octal = next;
              while (octal.length < 3 && /[0-7]/.test(source[i] ?? '')) octal += source[i++];
              bytes.push(parseInt(octal, 8));
            } else
              bytes.push(
                ({ n: 10, r: 13, t: 9, b: 8, f: 12 } as Record<string, number>)[next] ??
                  next.charCodeAt(0),
              );
          } else if (char === '(') {
            depth++;
            bytes.push(40);
          } else if (char === ')') {
            if (--depth) bytes.push(41);
          } else if (char === '\r') {
            if (source[i] === '\n') i++;
            bytes.push(10);
          } else bytes.push(char.charCodeAt(0));
        }
        if (depth) throw Error('Unterminated PDF string');
        result.push({ bytes: Buffer.from(bytes) });
        continue;
      }
      if (c === '<' && source[i + 1] !== '<') {
        const end = source.indexOf('>', i + 1);
        if (end < 0) throw Error('Unterminated PDF hex');
        let hex = source.slice(i + 1, end).replace(/\s/g, '');
        if (!/^[\da-f]*$/i.test(hex)) throw Error('Invalid PDF hex');
        if (hex.length % 2) hex += '0';
        result.push({ bytes: Buffer.from(hex, 'hex') });
        i = end + 1;
        continue;
      }
      // Inline dictionaries/images are not admitted text inputs in these fixtures.
      if ('<>{}'.includes(c)) throw Error('Unadmitted PDF inline dictionary/image');
      const start = i++;
      while (i < source.length && !/[\s[\]()<>%]/.test(source[i]!)) i++;
      const word = source.slice(start, i);
      result.push(/^[-+]?(?:\d*\.\d+|\d+\.?\d*)$/.test(word) ? Number(word) : word);
    }
    if (array) throw Error('Unterminated PDF array');
    return result;
  };
  return read();
}
export function positionedPdfLines(
  streams: string[],
  decode: (font: string, bytes: Buffer) => string,
  page: { rotation: number; size: { width: number; height: number } },
) {
  const rotation: Record<number, Matrix> = {
    0: identity,
    90: [0, -1, 1, 0, 0, page.size.width],
    180: [-1, 0, 0, -1, page.size.width, page.size.height],
    270: [0, 1, -1, 0, page.size.height, 0],
  };
  const display = rotation[page.rotation];
  if (!display) throw Error('Unadmitted PDF rotation');
  let graphics = { ctm: display, font: '', leading: 0, rise: 0 },
    text: Matrix = identity,
    line: Matrix = identity;
  const stack: (typeof graphics)[] = [],
    args: Token[] = [];
  const segments: { text: string; x: number; y: number; order: number }[] = [];
  const numbers = (count: number) => {
    if (args.length !== count || args.some((a) => typeof a !== 'number'))
      throw Error('Invalid PDF positioning operands');
    return args as number[];
  };
  const nextLine = (x: number, y: number) => {
    line = multiply(line, [1, 0, 0, 1, x, y]);
    text = line;
  };
  const show = (value: Token | undefined) => {
    const chunks = Array.isArray(value) ? value : [value];
    let content = '';
    for (const chunk of chunks) {
      if (typeof chunk === 'number') continue; // TJ kerning changes advance, not this baseline.
      if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk) || !('bytes' in chunk))
        throw Error('Invalid PDF shown text');
      if (!graphics.font) throw Error('Shown text without font');
      content += decode(graphics.font, chunk.bytes);
    }
    if (!content) return;
    const matrix = multiply(graphics.ctm, text);
    if (Math.abs(matrix[1]) > 0.0001 || matrix[0] <= 0)
      throw Error('Unadmitted non-horizontal displayed text baseline');
    segments.push({
      text: content,
      x: matrix[4] + graphics.rise * matrix[2],
      y: matrix[5] + graphics.rise * matrix[3],
      order: segments.length,
    });
  };
  for (const token of tokens(streams.join('\n'))) {
    if (typeof token !== 'string' || token.startsWith('/')) {
      args.push(token);
      continue;
    }
    switch (token) {
      case 'q':
        stack.push({ ...graphics });
        break;
      case 'Q': {
        const prior = stack.pop();
        if (!prior) throw Error('Unbalanced PDF graphics state');
        graphics = prior;
        break;
      }
      case 'cm':
        graphics.ctm = multiply(graphics.ctm, numbers(6) as unknown as Matrix);
        break;
      case 'BT':
        text = identity;
        line = identity;
        break;
      case 'Tm':
        text = [...numbers(6)] as unknown as Matrix;
        line = text;
        break;
      case 'Tf':
        if (
          args.length !== 2 ||
          typeof args[0] !== 'string' ||
          !args[0].startsWith('/') ||
          typeof args[1] !== 'number'
        )
          throw Error('Invalid PDF font');
        graphics.font = args[0];
        break;
      case 'TL':
        graphics.leading = numbers(1)[0]!;
        break;
      case 'Ts':
        graphics.rise = numbers(1)[0]!;
        break;
      case 'Td': {
        const n = numbers(2);
        nextLine(n[0]!, n[1]!);
        break;
      }
      case 'TD': {
        const n = numbers(2);
        graphics.leading = -n[1]!;
        nextLine(n[0]!, n[1]!);
        break;
      }
      case 'T*':
        numbers(0);
        nextLine(0, -graphics.leading);
        break;
      case "'":
        if (args.length !== 1) throw Error('Invalid PDF quote');
        nextLine(0, -graphics.leading);
        show(args[0]);
        break;
      case '"':
        if (args.length !== 3 || typeof args[0] !== 'number' || typeof args[1] !== 'number')
          throw Error('Invalid PDF double quote');
        nextLine(0, -graphics.leading);
        show(args[2]);
        break;
      case 'Tj':
      case 'TJ':
        if (args.length !== 1) throw Error('Invalid PDF text operands');
        show(args[0]);
        break;
    }
    args.length = 0;
  }
  if (stack.length) throw Error('Unclosed PDF graphics state');
  // Group baselines with a 0.01pt tolerance, then order by displayed y/x. Same-
  // baseline Tj/TJ splits (including font changes/BT/ET) do not introduce breaks.
  const lines: { y: number; segments: typeof segments }[] = [];
  for (const segment of segments) {
    let target = lines.find((l) => Math.abs(l.y - segment.y) <= 0.01);
    if (!target) {
      target = { y: segment.y, segments: [] };
      lines.push(target);
    }
    target.segments.push(segment);
  }
  lines.sort((a, b) => b.y - a.y);
  return lines.map((l) => ({
    y: l.y,
    text: l.segments
      .sort((a, b) => a.x - b.x || a.order - b.order)
      .map((s) => s.text)
      .join(''),
    runs: l.segments,
  }));
}
