import {
  canvasStyles,
  canvasText,
  ioColors,
  isIOColor,
  parseIOStyle,
  type ModelDocument,
  type ProcedureIO,
} from '@xtea/model';

type Style = { foreground?: string; background?: string; underline?: boolean };

/** Interpret native UTF-16 character ranges in document order, without treating design text as HTML. */
export function ioMockup(document: ModelDocument, io: ProcedureIO, ink = false) {
  if (io.kind !== 'IOPanel' && io.kind !== 'IOSpool')
    throw new Error('未対応のレイアウト形式です。');
  const a = io.attributes;
  const content = canvasText(io);
  if (content.length > 250_000)
    throw new Error('入出力レイアウトの文字数が表示上限を超えています。');
  // The shared canvas accessor also hydrates unmarked old designs. An empty
  // canonical list on a marked owner is intentional; never revive removed styles.
  const styles = canvasStyles(document, io.id);
  if (styles.length > 4000) throw new Error('入出力の文字スタイルが表示上限を超えています。');
  const starts = new Map<number, { index: number; style: Style }[]>();
  const ends = new Map<number, number[]>();
  const color = (key: string | undefined) => (key && isIOColor(key) ? ioColors[key] : undefined);
  styles.forEach(({ attributes: { Value: value } }, index) => {
    const parsed = parseIOStyle(value ?? '', content.length);
    if (!parsed) throw new Error('入出力文字スタイルの範囲または色が不正です: ' + (value ?? ''));
    const { start, end, type } = parsed;
    // Native style offsets must not bisect a supplementary Unicode scalar.
    if (
      /[\udc00-\udfff]/.test(content.charAt(start)) ||
      /[\udc00-\udfff]/.test(content.charAt(end))
    )
      throw new Error('入出力文字スタイルの範囲が不正です: ' + value);
    const style =
      type === 'UL'
        ? { underline: true }
        : type === 'FG'
          ? { foreground: ioColors[parsed.color] }
          : { background: ioColors[parsed.color] };
    if (!starts.has(start)) starts.set(start, []);
    starts.get(start)!.push({ index, style });
    if (!ends.has(end)) ends.set(end, []);
    ends.get(end)!.push(index);
  });
  const background = color(a.Background) ?? '#fff';
  if (a.Background && !color(a.Background))
    throw new Error('未対応の入出力背景色です: ' + a.Background);
  const active = new Map<number, Style>();
  const lines: { value: string; style: Style }[][] = [[]];
  let current: Style = {};
  let position = 0;
  for (const char of content) {
    const start = starts.get(position),
      end = ends.get(position);
    for (const index of end ?? []) active.delete(index);
    for (const item of start ?? []) active.set(item.index, item.style);
    if (start || end)
      current = Object.assign(
        {},
        ...Array.from(active)
          .toSorted(([first], [second]) => first - second)
          .map(([, style]) => style),
      );
    position += char.length;
    if (char === '\n') {
      if (lines.length >= 5000) throw new Error('入出力レイアウトの行数が表示上限を超えています。');
      lines.push([]);
    } else {
      const row = lines.at(-1)!;
      const run = row.at(-1);
      if (run && run.style === current) run.value += char;
      else row.push({ value: char, style: current });
    }
  }
  const inkPanel = ink && io.kind === 'IOPanel' && background === ioColors.BLACK;
  return {
    lines,
    background: inkPanel ? '#fff' : background,
    foreground: !inkPanel && background === ioColors.BLACK ? '#fff' : '#000',
    inkPanel,
  };
}
