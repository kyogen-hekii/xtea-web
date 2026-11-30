export type PrintBounds = { x: number; y: number; width: number; height: number };
export const paperSizes = { A4: [210, 297], A3: [297, 420], Letter: [215.9, 279.4] } as const;
export type Paper = keyof typeof paperSizes;
export const pixelsPerMm = 96 / 25.4;
export const printMargin = 10;
export const captionHeight = 24;

export function printTiles(
  bounds: PrintBounds,
  paper: Paper,
  landscape: boolean,
  percent: number | 'fit',
) {
  if (
    ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) ||
    bounds.width <= 0 ||
    bounds.height <= 0
  )
    throw new Error('印刷領域を計算できません。');
  if (percent !== 'fit' && (!Number.isFinite(percent) || percent < 10 || percent > 300))
    throw new Error('縮尺は10～300%を指定してください。');
  const [a, b] = paperSizes[paper];
  const [mmWidth, mmHeight] = landscape ? [b, a] : [a, b];
  const width = (mmWidth - printMargin * 2) * pixelsPerMm;
  const height = (mmHeight - printMargin * 2) * pixelsPerMm - captionHeight;
  const scale =
    percent === 'fit' ? Math.min(1, width / bounds.width, height / bounds.height) : percent / 100;
  const tileWidth = width / scale,
    tileHeight = height / scale;
  const columns = percent === 'fit' ? 1 : Math.ceil(bounds.width / tileWidth);
  const rows = percent === 'fit' ? 1 : Math.ceil(bounds.height / tileHeight);
  if (columns * rows > 200)
    throw new Error('印刷は200ページまでです。縮尺を下げるか用紙を変更してください。');
  const tiles = Array.from({ length: columns * rows }, (_, index) => ({
    x: bounds.x + (index % columns) * tileWidth,
    y: bounds.y + Math.floor(index / columns) * tileHeight,
    width: tileWidth,
    height: tileHeight,
  }));
  return { width, height, mmWidth, mmHeight, tiles };
}

export function printBounds(rectangles: readonly PrintBounds[], pad = 16): PrintBounds {
  if (!rectangles.length) throw new Error('印刷対象がありません。');
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const { x, y, width, height } of rectangles) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
  }
  return {
    x: left - pad,
    y: top - pad,
    width: right - left + pad * 2,
    height: bottom - top + pad * 2,
  };
}
