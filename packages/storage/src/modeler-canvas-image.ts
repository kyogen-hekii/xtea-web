import {
  canvasDefaults,
  canvasSize,
  canvasStyles,
  canvasText,
  ioColors,
  isIOColor,
  isNativeXmlText,
  maxCanvasStyles,
  maxCanvasText,
  parseIOStyle,
  procedureIOName,
  type IOCanvas,
  type ModelDocument,
} from '@xtea/model';
import { StorageError } from './errors';

const escape = (text: string) =>
  text.replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]!);

/** Static I/O artwork for document output. Keep native UTF-16 positions and layer precedence. */
export function renderModelerCanvas(document: ModelDocument, entry: IOCanvas) {
  const defaults = canvasDefaults(entry.kind);
  const size = canvasSize(entry.attributes.Size || defaults.Size);
  const background = entry.attributes.Background || defaults.Background;
  const font = entry.attributes.FontSize ? Number(entry.attributes.FontSize) : 13;
  const text = canvasText(entry);
  const lines = text.split('\n');
  const styles = canvasStyles(document, entry.id);
  const refuse = () =>
    new StorageError(
      `画面「${procedureIOName(entry)}」のサイズ・文字・書式に未対応の値があります。`,
      422,
    );
  if (
    !size ||
    !isIOColor(background) ||
    !/^[0-9]{1,2}$/.test(entry.attributes.FontSize || '13') ||
    font < 8 ||
    font > 48 ||
    /[\r\t]/.test(text) ||
    text.length > maxCanvasText ||
    !isNativeXmlText(text) ||
    lines.length > 300 ||
    styles.length > maxCanvasStyles
  )
    throw refuse();
  const formats = styles.map((style) => {
    const format = parseIOStyle(style.attributes.Value ?? '', text.length);
    if (
      !format ||
      [format.start, format.end].some((offset) => /[\uDC00-\uDFFF]/.test(text[offset] ?? ''))
    )
      throw refuse();
    return format;
  });
  const cols = Math.max(size[0], ...lines.map((line) => [...line].length));
  if (cols > 400) throw refuse();
  const rowHeight = Math.ceil(font * 1.35),
    cellWidth = Math.ceil(font * 0.62);
  const width = cols * cellWidth + 16,
    height = Math.max(size[1], lines.length) * rowHeight + 16;
  const normal = ['BLACK', 'BLUE', 'GRAY'].includes(background) ? '#ffffff' : '#000000';
  const output: string[] = [];
  let offset = 0;
  for (const [index, line] of lines.entries()) {
    const end = offset + line.length;
    const touches = formats.filter((format) => format.start < end && format.end > offset);
    const edges = [
      ...new Set([
        offset,
        end,
        ...touches.flatMap((format) => [Math.max(offset, format.start), Math.min(end, format.end)]),
      ]),
    ].sort((a, b) => a - b);
    const top = 8 + rowHeight * index;
    let x = 8;
    for (let i = 0; i + 1 < edges.length; i++) {
      const start = edges[i]!,
        value = text.slice(start, edges[i + 1]!);
      const runWidth = [...value].length * cellWidth;
      let fg = normal,
        bg: string | undefined,
        underline = false;
      for (const format of touches) {
        if (format.start > start || format.end <= start) continue;
        if (format.type === 'UL') underline = true;
        else if (format.type === 'FG') fg = ioColors[format.color];
        else bg = ioColors[format.color];
      }
      if (bg)
        output.push(
          `<rect x="${x}" y="${top}" width="${runWidth}" height="${rowHeight}" fill="${bg}"/>`,
        );
      output.push(
        `<text x="${x}" y="${top + font}" fill="${fg}"${underline ? ' text-decoration="underline"' : ''} textLength="${runWidth}" lengthAdjust="spacingAndGlyphs">${escape(value)}</text>`,
      );
      x += runWidth;
    }
    offset = end + 1;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${ioColors[background]}"/><g font-family="monospace" font-size="${font}" xml:space="preserve">${output.join('')}</g></svg>`;
  return { width, height, bytes: Buffer.from(svg) };
}
