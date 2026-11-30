// Native I/O images are fixed-column text. Style ranges use UTF-16 positions in
// the decoded image, not byte positions in the XML attribute (Modeler.java:25378).
export const ioColors = {
  WHITE: '#ffffff',
  BLACK: '#000000',
  GRAY: '#808080',
  LIGHTGREY: '#c0c0c0',
  WINDOW: '#eeeeee',
  RED: '#ff0000',
  GREEN: '#00ff00',
  BLUE: '#0000ff',
  PINK: '#ffafaf',
  YELLOW: '#ffff00',
  MAGENTA: '#ff00ff',
  CYAN: '#00ffff',
  ORANGE: '#ffc800',
} as const;
export type IOColor = keyof typeof ioColors;
export const isIOColor = (value: string): value is IOColor => Object.hasOwn(ioColors, value);
export type TextRange = { start: number; end: number };
export type TextEdit = TextRange & { text: string };
export type IOStyle = TextRange & ({ type: 'UL' } | { type: 'BG' | 'FG'; color: IOColor });
export type SelectionBox = { row: number; column: number; width: number; height: number };
export type CanvasCell = { row: number; column: number };
export function rectangleBetween(a: CanvasCell, b: CanvasCell): SelectionBox {
  return {
    row: Math.min(a.row, b.row),
    column: Math.min(a.column, b.column),
    width: Math.abs(a.column - b.column) + 1,
    height: Math.abs(a.row - b.row) + 1,
  };
}
export function subtractTextRanges(range: TextRange, masks: TextRange[]): TextRange[] {
  const pieces: TextRange[] = [];
  let start = range.start;
  for (const mask of masks) {
    if (mask.end <= start) continue;
    if (mask.start >= range.end) break;
    if (mask.start > start) pieces.push({ start, end: mask.start });
    start = Math.min(mask.end, range.end);
  }
  if (start < range.end) pieces.push({ start, end: range.end });
  return pieces;
}
export const maxCanvasText = 100_000;
export const maxCanvasStyles = 2000;

export function parseIOStyle(value: string, length: number): IOStyle | undefined {
  const [a, b, type, color, ...extra] = value.split(',');
  if (!/^\d+$/.test(a ?? '') || !/^\d+$/.test(b ?? '') || extra.length) return;
  const start = Number(a),
    end = Number(b);
  if (start >= end || end > length + 1) return;
  if (type === 'UL' && color === undefined) return { start, end, type };
  if ((type === 'BG' || type === 'FG') && color && isIOColor(color))
    return { start, end, type, color };
}
export const encodeIOStyle = (style: IOStyle) =>
  `${style.start},${style.end},${style.type}${style.type === 'UL' ? '' : `,${style.color}`}`;

export function canvasSize(value: string): [number, number] | undefined {
  if (!/^\d{1,3},\d{1,3}$/.test(value)) return;
  const [width, height] = value.split(',').map(Number) as [number, number];
  if (width >= 1 && width <= 400 && height >= 1 && height <= 300) return [width, height];
}

function checkBox(box: SelectionBox, size: [number, number]) {
  const { row, column, width, height } = box;
  if (
    ![row, column, width, height].every((n) => Number.isSafeInteger(n) && n >= 1) ||
    column + width - 1 > size[0] ||
    row + height - 1 > size[1]
  )
    throw new Error('選択範囲がキャンバスの外です');
}

const offsets = (line: string) => {
  const columns = [0];
  for (const character of line) columns.push(columns.at(-1)! + character.length);
  return columns;
};

/** A range per row: never format the intervening text or the newline. */
export function boxRanges(text: string, size: [number, number], box: SelectionBox): TextRange[] {
  checkBox(box, size);
  const ranges: TextRange[] = [];
  let start = 0;
  text.split('\n').forEach((line, i) => {
    if (i + 1 >= box.row && i + 1 < box.row + box.height) {
      const cols = offsets(line);
      const a = cols[box.column - 1] ?? line.length;
      const b = cols[box.column - 1 + box.width] ?? line.length;
      if (a !== b) ranges.push({ start: start + a, end: start + b });
    }
    start += line.length + 1;
  });
  return ranges;
}

/** The native style menu can color a blank region; pad to materialize the cells. */
export function paddingEdits(text: string, size: [number, number], box: SelectionBox): TextEdit[] {
  checkBox(box, size);
  const lines = text.split('\n');
  const edits: TextEdit[] = [];
  let offset = 0;
  const end = box.column + box.width - 1;
  for (const [i, line] of lines.entries()) {
    offset += line.length;
    if (i + 1 >= box.row && i + 1 < box.row + box.height) {
      const missing = end - [...line].length;
      if (missing > 0) edits.push({ start: offset, end: offset, text: ' '.repeat(missing) });
    }
    offset++;
  }
  let tail = '';
  for (let row = lines.length + 1; row < box.row + box.height; row++)
    tail += '\n' + (row >= box.row ? ' '.repeat(end) : '');
  if (tail) edits.push({ start: text.length, end: text.length, text: tail });
  return edits;
}

/** Changes only the requested cells. New rows and columns are padded with spaces. */
export function boxEdits(
  text: string,
  size: [number, number],
  box: SelectionBox,
  value?: string,
): TextEdit[] {
  checkBox(box, size);
  if (value === undefined && (box.width < 2 || box.height < 2))
    throw new Error('罫線には2行・2列以上が必要です');
  if (
    value !== undefined &&
    (box.height !== 1 || /[\t\r\n]/.test(value) || [...value].length !== box.width)
  )
    throw new Error('配置する文字はタブ・改行のない1行にしてください');
  const lines = text.split('\n');
  const edits: TextEdit[] = [];
  let start = 0;
  let tail = '';
  for (let i = 0; i < Math.max(lines.length, box.row + box.height - 1); i++) {
    const line = lines[i] ?? '';
    if (i >= lines.length) tail += '\n';
    if (i + 1 >= box.row && i + 1 < box.row + box.height) {
      const row = i + 1 - box.row;
      const writes: [number, string][] =
        value !== undefined
          ? [[box.column - 1, value]]
          : row === 0 || row === box.height - 1
            ? [
                [
                  box.column - 1,
                  (row === 0 ? '┌' : '└') + '─'.repeat(box.width - 2) + (row === 0 ? '┐' : '┘'),
                ],
              ]
            : [
                [box.column - 1, '│'],
                [box.column + box.width - 2, '│'],
              ];
      const cols = offsets(line);
      let endColumn = cols.length - 1;
      let extension = '';
      for (const [column, written] of writes) {
        const a = cols[column] ?? line.length;
        const b = cols[column + [...written].length] ?? line.length;
        if (value === undefined && /[^ ─│┌┐└┘]/u.test(line.slice(a, b)))
          throw new Error('既存の文字に罫線を重ねることはできません');
        if (column >= cols.length - 1 && i < lines.length) {
          extension += ' '.repeat(Math.max(0, column - endColumn)) + written;
        } else if (i >= lines.length) {
          tail += ' '.repeat(Math.max(0, column - endColumn)) + written;
        } else if (line.slice(a, b) !== written) {
          edits.push({ start: start + a, end: start + b, text: written });
        }
        endColumn = Math.max(endColumn, column + [...written].length);
      }
      if (extension)
        edits.push({ start: start + line.length, end: start + line.length, text: extension });
    }
    start += line.length + 1;
  }
  if (tail) edits.push({ start: text.length, end: text.length, text: tail });
  return edits;
}

/** A plain text draft does not carry styling on newly inserted/replaced text. */
export function difference(before: string, after: string): TextEdit[] {
  if (before === after) return [];
  let start = 0,
    oldEnd = before.length,
    newEnd = after.length;
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
  if (/[\uDC00-\uDFFF]/.test(before[start] ?? '') || /[\uDC00-\uDFFF]/.test(after[start] ?? ''))
    start--;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  if (/[\uDC00-\uDFFF]/.test(before[oldEnd] ?? '') || /[\uDC00-\uDFFF]/.test(after[newEnd] ?? '')) {
    oldEnd++;
    newEnd++;
  }
  return [{ start, end: oldEnd, text: after.slice(start, newEnd) }];
}

export function rebaseRange(range: TextRange, edit: TextEdit): TextRange[] {
  if (range.end <= edit.start) return [range];
  const shift = edit.text.length - (edit.end - edit.start);
  if (range.start >= edit.end) return [{ start: range.start + shift, end: range.end + shift }];
  const result: TextRange[] = [];
  if (range.start < edit.start) result.push({ start: range.start, end: edit.start });
  if (range.end > edit.end)
    result.push({ start: edit.start + edit.text.length, end: range.end + shift });
  return result;
}
