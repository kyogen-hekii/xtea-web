import sharp from 'sharp';
import { isTerminalHostError, terminalHostError } from './errors';
import { rgb, type PDFPage, type PDFDocument, type PDFImage } from 'pdf-lib';
import { resolveAsset, sourceField } from '@xtea/model';
import { encodeBarcode } from '@xtea/model/barcode';
import type { ReportGraphicRenderer } from './application-report-pdf';

const empty = { width: 0, height: 0, draw() {} };
const budgets = new WeakMap<
  PDFDocument,
  {
    commands: number;
    rectangles: number;
    pixels: number;
    images: Map<string, Promise<PDFImage | string>>;
  }
>();
function bounds(page: PDFPage, x: number, y: number, w: number, h: number) {
  if (x < 0 || y < 0 || x + w > page.getWidth() || y + h > page.getHeight())
    throw new Error('PDF描画がページの範囲を超えています。');
}
/** XF290:547–630, XFUtility:1693–1730/1856–1937. No filesystem/network IO.
 * Assets are the snapshot read from the invocation's current project connection. */
export const renderReportGraphic: ReportGraphicRenderer = async ({
  pdf,
  token,
  phrase,
  assets,
  document,
  fn,
  externalValue,
  font,
  warning,
  position,
}) => {
  let budget = budgets.get(pdf);
  if (!budget) {
    budget = { commands: 0, rectangles: 0, pixels: 0, images: new Map() };
    budgets.set(pdf, budget);
  }
  if (++budget.commands > 2000) throw terminalHostError(new Error('PDF描画は2000個以内です。'));
  const args = token.args;
  // XF290:470 draws Line/Rect only in PARAGRAPH. Header chunks get null cb
  // (505/523), so geometry and Barcode are excluded, but images remain valid.
  if (phrase.block === 'HEADER' && ['Line', 'Rect', 'Barcode'].includes(token.kind))
    return undefined;
  if (['DataSourceImage', 'Barcode'].includes(token.kind)) {
    const table = document.tables.find((table) => table.id === fn.table)!;
    // Function290 help: unknown/non-primary/non-reference sources ignore the keyword.
    if (!sourceField(document, table, args[0] ?? '')) return undefined;
  }
  if (token.kind === 'Line' || token.kind === 'Rect') {
    const [x1, y1, x2, y2] = args.slice(0, 4).map(Number) as [number, number, number, number];
    return {
      ...empty,
      positioning: 'absolute',
      draw(page) {
        bounds(page, Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
        if (token.kind === 'Line')
          page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 1 });
        else
          page.drawRectangle({
            x: Math.min(x1, x2),
            y: Math.min(y1, y2),
            width: Math.abs(x2 - x1),
            height: Math.abs(y2 - y1),
            borderWidth: 1,
            borderColor: rgb(0, 0, 0),
          });
      },
    };
  }
  if (token.kind === 'Barcode') {
    const data = encodeBarcode(externalValue(args[0]!), args[1] || 'NW7');
    budget.rectangles += data.rectangles.length;
    if (budget.rectangles > 200000)
      throw terminalHostError(new Error('PDFバーコードの描画上限を超えています。'));
    const scale = 0.8; // iText default X and 24-point linear bar height.
    const size = 8;
    // Controls stay in the encoded payload, but are not printable label glyphs.
    const label =
      data.type === 'PDF417'
        ? ''
        : Array.from(data.value, (char) =>
            char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? ' ' : char,
          ).join('');
    const glyphs = new Set(font.getCharacterSet());
    if (Array.from(label).some((char) => !glyphs.has(char.codePointAt(0)!)))
      throw new Error('PDFバーコードの可読文字が印刷フォントにありません: ' + phrase.fontId);
    const labelWidth = label ? font.widthOfTextAtSize(label, size) : 0;
    const labelHeight = label ? 10 : 0;
    const width = Math.max(data.width * scale, labelWidth),
      height = data.height * scale + labelHeight;
    return {
      width,
      height,
      draw(page, x, y) {
        bounds(page, x, y, width, height);
        page.drawRectangle({ x, y, width, height, color: rgb(1, 1, 1) });
        const left = x + (width - data.width * scale) / 2;
        for (const r of data.rectangles)
          page.drawRectangle({
            x: left + r.x * scale,
            y: y + height - (r.y + r.height) * scale,
            width: r.width * scale,
            height: r.height * scale,
            color: rgb(0, 0, 0),
          });
        if (label) page.drawText(label, { x: x + (width - labelWidth) / 2, y, size, font });
      },
    };
  }
  const reference = token.kind === 'DataSourceImage' ? externalValue(args[0]!) : (args[0] ?? '');
  // XF290:580–596,615–632: failure to acquire an image omits this chunk,
  // not the report. Resolve only against project bytes: never retry via IO.
  // Keep externalValue(), aggregate budgets and draw/layout failures OUTSIDE
  // recovery; these are not failures to obtain the native image.
  const unavailable = (reason: string) => {
    // Image values are data, not safe display names: they may contain signed
    // URL credentials/tokens or private host directories. Publish no part of
    // them, even for rejected paths; numeric definition positions suffice.
    warning?.(
      'PDF画像を省略: 機能 ' +
        JSON.stringify(fn.id) +
        ' (' +
        JSON.stringify(fn.name) +
        ') / ' +
        (position ?? '画像チャンク') +
        ' — ' +
        reason,
    );
    return undefined;
  };
  const resolved = resolveAsset(reference, assets, document.attributes.ImageFileFolder ?? '');
  if (resolved.status !== 'resolved') return unavailable(resolved.reason);
  const asset = assets.find((asset) => asset.path === resolved.path)!;
  if (
    asset.kind !== 'image' ||
    !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(asset.mime)
  )
    return unavailable('PDF画像形式はPNG/JPEG/GIF/WebPです');
  const bytes = Buffer.from(asset.base64, 'base64');
  if (!bytes.length || bytes.length > 8 * 1024 * 1024)
    return unavailable('画像のバイト列が空、または各8MiBの上限を超えています');
  // Do not let a mislabeled SVG/other decoder interpret external resource references.
  const signature =
    asset.mime === 'image/png'
      ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      : asset.mime === 'image/jpeg'
        ? bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
        : asset.mime === 'image/gif'
          ? /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii'))
          : bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
            bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  if (!signature) return unavailable('画像の署名が形式と一致しません');
  const [dx, dy, requestedWidth, requestedHeight] = [1, 2, 3, 4].map((i) =>
    Number(args[i] || 0),
  ) as [number, number, number, number];
  let pending = budget.images.get(resolved.path);
  if (!pending) {
    // Table cells can prepare concurrently. Cache the promise before decoding so
    // repeated assets count their pixels once and embed one image resource.
    const currentBudget = budget;
    pending = (async () => {
      let png: Buffer;
      let pixels: number;
      try {
        // Explicit codecs and per-image decompressed bound. First frame only,
        // matching native BufferedImage; MIME/codec mismatch is never accepted.
        const decoder = sharp(bytes, { limitInputPixels: 16 * 1024 * 1024, animated: false });
        const meta = await decoder.metadata();
        if ('image/' + meta.format !== asset.mime) return '画像のコーデックが形式と一致しません';
        pixels = (meta.width ?? 0) * (meta.height ?? 0);
        png = await decoder.png().toBuffer();
      } catch (error) {
        if (isTerminalHostError(error)) throw error;
        return '画像を読み込めません（破損・非対応形式・画素数上限16Miを確認）';
      }
      currentBudget.pixels += pixels;
      if (currentBudget.pixels > 32 * 1024 * 1024)
        throw terminalHostError(new Error('PDF画像の合計画素数上限32Miを超えています。'));
      try {
        return await pdf.embedPng(png);
      } catch (error) {
        if (isTerminalHostError(error)) throw error;
        return '画像をPDF用に読み込めません';
      }
    })();
    budget.images.set(resolved.path, pending);
  }
  const image = await pending;
  if (typeof image === 'string') return unavailable(image);
  // scaleToFit when both positive; native single-axis defaults cap enlargement at 100%.
  const scale =
    requestedWidth > 0 && requestedHeight > 0
      ? Math.min(requestedWidth / image.width, requestedHeight / image.height)
      : Math.min(
          requestedWidth > 0 ? requestedWidth / image.width : 1,
          requestedHeight > 0 ? requestedHeight / image.height : 1,
        );
  const width = image.width * scale,
    height = image.height * scale;
  return {
    // PdfChunk.width is scaled image width; X offset is draw-only.
    width,
    height: Math.max(0, height + dy) + Math.max(0, -dy),
    ascent: Math.max(0, height + dy),
    // XFUtility:1693–1728 leaves Image's Rectangle border width UNDEFINED=-1.
    // PdfLine:202 includes getBorderWidthTop() in changeLeading. Keep that
    // source layout contribution distinct from physical header/table bounds.
    lineHeight: Math.max(0, height + dy - 1),
    descent: Math.max(0, -dy),
    draw(page, x, y) {
      bounds(page, x + dx, y + dy, width, height);
      page.drawImage(image, { x: x + dx, y: y + dy, width, height });
    },
  };
};
