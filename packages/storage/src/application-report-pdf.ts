import { PDFDocument, StandardFonts, rgb, degrees, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { isTerminalHostError, terminalHostError } from './errors';
import { PhraseChunkSequence, wrapReportAtoms } from './application-report-layout';
import {
  editorSystemOf,
  resolvePrintFont,
  type ModelDocument,
  type ModelFunction,
  type ProjectAsset,
  type ReportDefinition,
  type ReportPhrase,
  type ReportToken,
  type RecordValues,
} from '@xtea/model';

export type ReportText = { text: string; color?: string };
export type ReportGraphic = {
  /** Absolute page drawing, not a Phrase chunk: no width, leading or text boundary. */
  positioning?: 'absolute';
  width: number;
  height: number;
  /** Physical image height above the baseline, including signed Y offset. */
  ascent?: number;
  /** Native changeLeading contribution, when different from physical ascent. */
  lineHeight?: number;
  /** Below-baseline extent for header/table metrics, not added to paragraph line height. */
  descent?: number;
  /** Inline: PDF baseline; absolute: page origin (0,0), before paragraph admission. */
  draw: (page: PDFPage, x: number, y: number) => void;
};
/** R16 extension: prepare/validate all graphics before layout or runtime commit.
 * Line/Rect use absolute PDF coordinates and never enter flow. Other absolute
 * elements declare positioning='absolute'; width/height then do not affect layout. */
export type ReportGraphicRenderer = (input: {
  /** Cooperative adapter interruption; late results are never published. */
  signal?: AbortSignal;
  pdf: PDFDocument;
  font: PDFFont;
  token: ReportToken;
  phrase: ReportPhrase;
  assets: readonly ProjectAsset[];
  document: ModelDocument;
  fn: ModelFunction;
  values: Readonly<RecordValues>;
  /** Same XF290 external-value adapter as DataSource text, without blank padding. */
  externalValue: (source: string) => string;
  /** Recoverable acquisition diagnostics; never a substitute for a fatal exception. */
  warning?: (message: string) => void;
  /** Numeric definition position only; never a datasource value, filename or raw token. */
  position?: string;
}) => Promise<ReportGraphic | undefined>;
export type ReportCellInput = {
  phrase: ReportPhrase;
  text: (token: ReportToken) => ReportText;
  fn?: ModelFunction;
  values?: Readonly<RecordValues>;
  externalValue?: (source: string) => string;
  /** XF390:898–906,981–989: failed detail images retain the external filename. */
  imageFallback?: boolean;
};
export type ReportTableInput = {
  widths: number[];
  caption?: ReportCellInput;
  headings: ReportCellInput[];
  rows: ReportCellInput[][];
  total?: ReportCellInput[];
};
export type ReportBodyBlock = ReportTableInput | { captionOnly: ReportCellInput };
export type RenderReportInput = {
  signal?: AbortSignal;
  document: ModelDocument;
  fn: ModelFunction;
  definition: ReportDefinition;
  assets: readonly ProjectAsset[];
  text: (token: ReportToken) => ReportText;
  values?: Readonly<RecordValues>;
  externalValue?: (source: string) => string;
  graphics?: ReportGraphicRenderer;
  warning?: (message: string) => void;
  tables?: ReportBodyBlock[];
  footer?: Omit<ReportCellInput, 'phrase'>;
};
type Atom = {
  text?: string;
  graphic?: ReportGraphic;
  width: number;
  color?: string;
  chunk: object;
};
type Prepared = {
  phrase: ReportPhrase;
  font: PDFFont;
  lines: Atom[][];
  drawings: ReportGraphic[];
  /** Base leading is not enlarged by an image on a different line. */
  leading: number;
  lineHeights: number[];
  ascent: number;
};

/** Preserve trusted refusal identity; ordinary renderer failures stay ordinary. */
function throwReportFailures(failures: readonly unknown[]) {
  if (failures.length) throw failures.find(isTerminalHostError) ?? failures[0];
}

/** Drain every independently started part before selecting an error. Factories
 * also capture synchronous validation throws. Serial batches retain ordering and
 * peak concurrency across phases/tables while still inspecting later parts. */
async function settleReportParts<T>(
  parts: readonly (() => T | PromiseLike<T>)[],
  parallel = true,
): Promise<T[]> {
  let settled: PromiseSettledResult<T>[] = [];
  if (parallel) settled = await Promise.allSettled(parts.map(async (part) => part()));
  else
    for (const part of parts) {
      try {
        settled.push({ status: 'fulfilled', value: await part() });
      } catch (reason) {
        settled.push({ status: 'rejected', reason });
      }
    }
  throwReportFailures(settled.flatMap((part) => (part.status === 'rejected' ? [part.reason] : [])));
  return settled.flatMap((part) => (part.status === 'fulfilled' ? [part.value] : []));
}

/** Session:671–682 font-ID resolution, without its silent Times-Roman fallback.
 * Embedded Unicode fonts retain ToUnicode maps; missing glyphs fail before any commit. */
export async function resolveReportFont(
  pdf: PDFDocument,
  document: ModelDocument,
  id: string,
  style: string,
  assets: readonly ProjectAsset[],
): Promise<PDFFont> {
  const matches = editorSystemOf(document).printFonts.filter((font) => font.id === id);
  if (matches.length !== 1) throw new Error('PDF印刷フォントIDが未定義または重複しています: ' + id);
  const a = matches[0]!.attributes;
  const name = a.PDFFontName ?? '';
  const resolution = resolvePrintFont(name, a.PDFEncoding ?? '', assets);
  const standards: Record<string, string[]> = {
    Helvetica: [
      StandardFonts.Helvetica,
      StandardFonts.HelveticaBold,
      StandardFonts.HelveticaOblique,
      StandardFonts.HelveticaBoldOblique,
    ],
    'Times-Roman': [
      StandardFonts.TimesRoman,
      StandardFonts.TimesRomanBold,
      StandardFonts.TimesRomanItalic,
      StandardFonts.TimesRomanBoldItalic,
    ],
    Courier: [
      StandardFonts.Courier,
      StandardFonts.CourierBold,
      StandardFonts.CourierOblique,
      StandardFonts.CourierBoldOblique,
    ],
  };
  if (resolution.status === 'standard') {
    const index = style === 'BOLD' ? 1 : style === 'ITALIC' ? 2 : style === 'BOLDITALIC' ? 3 : 0;
    return pdf.embedFont(standards[resolution.name]![index]!);
  }
  if (resolution.status !== 'asset')
    throw new Error('PDFフォント: ' + resolution.reason + ' (' + name + ')');
  const asset = assets.find((asset) => asset.path === resolution.path)!;
  try {
    return await pdf.embedFont(Buffer.from(asset.base64, 'base64'), { subset: true });
  } catch (error) {
    if (isTerminalHostError(error)) throw error;
    throw new Error('PDFフォントを読み込めません: ' + name);
  }
}
function color(value = '') {
  const names: Record<string, string> = {
    black: '000000',
    red: 'ff0000',
    blue: '0000ff',
    // XFUtility.convertStringToColor: java.awt.Color.{green,orange}.darker().
    green: '00b200',
    orange: 'b28c00',
    magenta: 'ff00ff',
    white: 'ffffff',
    gray: '808080',
  };
  const hex = names[value.toLowerCase()] || value.replace('#', '');
  return /^[\da-f]{6}$/i.test(hex)
    ? rgb(
        parseInt(hex.slice(0, 2), 16) / 255,
        parseInt(hex.slice(2, 4), 16) / 255,
        parseInt(hex.slice(4), 16) / 255,
      )
    : rgb(0, 0, 0);
}
/** Genuine PDF renderer, intentionally independent of SQL/HTTP and application IDs.
 * XF290:392–545 (page/margins/header/body/footer), XF290_Phrase:1368–1402 (indents/spacing). */
export async function renderReportPdf(input: RenderReportInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(input.fn.name);
  pdf.setCreator('X-TEA Web');
  const { definition: def } = input;
  const [left, right, top, bottom] = def.margins;
  const bodyWidth = def.page[0] - left - right;
  const headerCount = def.phrases.filter((p) => p.block === 'HEADER').length;
  let totalText = 0;
  const fonts = new Map<string, Promise<PDFFont>>();
  let cellFallbackFont: Promise<PDFFont> | undefined;
  // XF290:460 / XF390:719 create Paragraph(new Phrase("")): default 12pt font,
  // 1.5 leading. Adding the configured-font Phrase flattens its chunks; it does
  // not replace the outer paragraph's leading (iText Phrase.add:331–350).
  const paragraphLeading = 18;
  const prepare = async (
    phrase: ReportPhrase,
    width: number,
    context: ReportCellInput = { phrase, ...input },
    position = '句 ' + (def.phrases.indexOf(phrase) + 1),
    overrideFont?: PDFFont,
    flowingParagraph = true,
  ): Promise<Prepared> => {
    let font = overrideFont;
    if (!font) {
      const key = phrase.fontId + '/' + phrase.style;
      if (!fonts.has(key))
        fonts.set(
          key,
          resolveReportFont(pdf, input.document, phrase.fontId, phrase.style, input.assets),
        );
      font = await fonts.get(key)!;
    }
    input.signal?.throwIfAborted();
    const glyphs = new Set(font.getCharacterSet());
    const atoms: Atom[] = [];
    const drawings: ReportGraphic[] = [];
    const chunks = new PhraseChunkSequence();
    const tokenFailures: unknown[] = [];
    let fallback: Prepared | undefined;
    for (const [tokenIndex, token] of phrase.tokens.entries()) {
      try {
        input.signal?.throwIfAborted();
        if (['Image', 'DataSourceImage', 'Barcode', 'Line', 'Rect'].includes(token.kind)) {
          if (!input.graphics) throw new Error('PDF描画アダプター未接続 (R16): ' + token.kind);
          const graphic = await input.graphics({
            signal: input.signal,
            pdf,
            font,
            token,
            phrase,
            warning: input.warning,
            position: position + ' / ' + token.kind + ' ' + (tokenIndex + 1),
            assets: input.assets,
            document: input.document,
            fn: context.fn ?? input.fn,
            values: context.values ?? {},
            externalValue: (source) => {
              input.signal?.throwIfAborted();
              if (!context.externalValue)
                throw new Error('PDFデータソース外部表現アダプター未接続');
              return context.externalValue(source);
            },
          });
          input.signal?.throwIfAborted();
          if (graphic) {
            if (![graphic.width, graphic.height].every((v) => Number.isFinite(v) && v >= 0))
              throw new Error('PDF描画サイズが不正です。');
            // Absolute drawings are outside Phrase.add (XF290:469–480 /
            // XF390:728–739). Width zero alone does not identify an absolute
            // drawing: even zero-width inline images remain chunk barriers.
            if (graphic.positioning === 'absolute' || ['Line', 'Rect'].includes(token.kind))
              drawings.push(graphic);
            else {
              chunks.barrier();
              atoms.push({ graphic, width: graphic.width, chunk: {} });
            }
            continue;
          }
          // Omit the unavailable chunk before wrapping: zero-width placeholder
          // atoms would still affect line heights. Only XF390 detail cells use text.
          if (!context.imageFallback || token.kind !== 'DataSourceImage') continue;
          // XF390:898–908,981–991 constructs Cell(String), not a Phrase
          // using fontTableCellData. Its default is Helvetica/12/normal/black.
          // This image-only cell has already validated its configured font above;
          // do not relax ordinary font failures or substitute for other text.
          const text = context.externalValue!(token.args[0]!);
          const fallbackPhrase = {
            ...phrase,
            fontSize: 12,
            style: 'NORMAL',
            tokens: [{ kind: 'Text', args: [text], raw: '' }],
          };
          cellFallbackFont ??= pdf.embedFont(StandardFonts.Helvetica);
          fallback = await prepare(
            fallbackPhrase,
            width,
            {
              ...context,
              imageFallback: false,
              text: () => ({ text }),
            },
            position,
            await cellFallbackFont,
            flowingParagraph,
          );
          continue;
        }
        const value = context.text(token);
        totalText += value.text.length;
        if (totalText > 200000)
          throw terminalHostError(new Error('PDFの文字数上限を超えています。'));
        // The resolver excludes unknown DataSource keywords with an empty result;
        // known blank fields are padded to one space (XF290:563–565).
        if (token.kind === 'DataSource' && value.text === '') continue;
        const text = value.text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
        const explicitColor = value.color != null || token.kind === 'DataSource';
        const resolvedColor = color(value.color);
        const chunk = chunks.add({
          content: text,
          font: {
            baseFont: font,
            family: -1,
            size: phrase.fontSize,
            style: ['NORMAL', 'BOLD', 'ITALIC', 'BOLDITALIC', 'UNDERLINE'].indexOf(phrase.style),
            // Font.compareTo distinguishes inherited null from explicit black.
            color: explicitColor
              ? [resolvedColor.red, resolvedColor.green, resolvedColor.blue].join(',')
              : null,
          },
        });
        for (const char of text) {
          if (char !== '\n' && !glyphs.has(char.codePointAt(0)!))
            throw new Error('PDFフォントに文字がありません: ' + char + ' (' + phrase.fontId + ')');
          atoms.push({
            text: char,
            width: char === '\n' ? 0 : font.widthOfTextAtSize(char, phrase.fontSize),
            color: value.color,
            chunk,
          });
        }
      } catch (error) {
        tokenFailures.push(error);
      }
    }
    throwReportFailures(tokenFailures);
    if (fallback) return { ...fallback, drawings: [...drawings, ...fallback.drawings] };
    const ascent = Math.max(
      phrase.fontSize,
      ...atoms.map((a) => a.graphic?.ascent ?? a.graphic?.height ?? 0),
    );
    const descent = Math.max(phrase.fontSize * 0.5, ...atoms.map((a) => a.graphic?.descent ?? 0));
    const flowing = flowingParagraph && phrase.block !== 'HEADER';
    const leading = flowing ? paragraphLeading : ascent + descent;
    const lines = wrapReportAtoms(atoms, width, {
      text: ' ',
      width: font.widthOfTextAtSize(' ', phrase.fontSize),
      chunk: {},
    });
    // XF290:583,625 / XF390:1094,1137 create image chunks with changeLeading.
    // iText PdfLine:200–204 enlarges ONLY that line to scaledHeight + offsetY
    // + borderWidthTop. The native default border is -1, not a physical descent.
    const lineHeights = lines.map((line) =>
      flowing
        ? Math.max(
            leading,
            ...line.map(
              (a) => a.graphic?.lineHeight ?? a.graphic?.ascent ?? a.graphic?.height ?? 0,
            ),
          )
        : leading,
    );
    return { phrase, font, lines, drawings, leading, lineHeights, ascent };
  };
  let prepared: Prepared[] = [];
  type PreparedTable = {
    widths: number[];
    caption?: Prepared;
    headings: Prepared[];
    rows: Prepared[][];
    total?: Prepared[];
  };
  const tables: (PreparedTable | { captionOnly: Prepared })[] = [];
  await settleReportParts(
    [
      async () => {
        prepared = await settleReportParts(
          def.phrases.map(
            (phrase) => () =>
              prepare(
                phrase,
                phrase.block === 'HEADER'
                  ? bodyWidth / (headerCount > 1 ? 2 : 1) - 4
                  : bodyWidth - phrase.left - phrase.right,
                { phrase, ...input, ...(phrase.block === 'FOOTER' ? input.footer : {}) },
              ),
          ),
        );
      },
      ...(input.tables ?? []).map((table, tableIndex) => async () => {
        if ('captionOnly' in table) {
          const cell = table.captionOnly;
          tables.push({ captionOnly: await prepare(cell.phrase, bodyWidth, cell) });
          return;
        }
        const sum = table.widths.reduce((a, b) => a + b, 0);
        if (sum <= 0 || table.headings.length !== table.widths.length)
          throw new Error('PDF表のカラム幅が不正です。');
        const widths = table.widths.map((width) => (bodyWidth * width) / Math.max(100, sum));
        const cells = (row: ReportCellInput[], rowPosition: string) => {
          if (row.length !== widths.length) throw new Error('PDF表のセル数が不正です。');
          return settleReportParts(
            row.map(
              (cell, i) => () =>
                prepare(
                  cell.phrase,
                  widths[i]! - 4,
                  cell,
                  '表 ' + (tableIndex + 1) + ' / ' + rowPosition + ' / 列 ' + (i + 1),
                  undefined,
                  false,
                ),
            ),
          );
        };
        const result: PreparedTable = { widths, headings: [], rows: [] };
        await settleReportParts(
          [
            async () => {
              if (table.caption)
                result.caption = await prepare(table.caption.phrase, bodyWidth, table.caption);
            },
            async () => {
              result.headings = await cells(table.headings, '見出し');
            },
            async () => {
              result.rows = await settleReportParts(
                table.rows.map((row, index) => () => cells(row, '行 ' + (index + 1))),
              );
            },
            async () => {
              if (table.total) result.total = await cells(table.total, '合計');
            },
          ],
          false,
        );
        tables.push(result);
      }),
    ],
    false,
  );
  const headers = prepared.filter((p) => p.phrase.block === 'HEADER');
  const rows: { cells: Prepared[]; height: number }[] = [];
  for (let i = 0; i < headers.length; i += headerCount > 1 ? 2 : 1) {
    const cells = headers.slice(i, i + (headerCount > 1 ? 2 : 1));
    rows.push({ cells, height: Math.max(...cells.map((p) => p.lines.length * p.leading)) });
  }
  // XF290:496–545 / XF390:659–705 use iText HeaderFooter, not body paragraphs.
  // iText 2.1.7 PdfDocument.doHeader reserves the rendered header height;
  // doFooter reserves its default 12pt phrase's 18pt line plus TWO more leadings.
  const headerHeight = rows.reduce((sum, row) => sum + row.height, 0);
  const footerHeight = def.pageNumbers ? 3 * paragraphLeading : 0;
  const limit = bottom + footerHeight;
  const bodyTop = def.page[1] - top - headerHeight;
  if (bodyTop - limit < 12) throw new Error('PDFヘッダー・余白がページ内に収まりません。');
  const drawingFailures: unknown[] = [];
  const drawPart = (part: () => void) => {
    try {
      part();
    } catch (error) {
      drawingFailures.push(error);
    }
  };
  const drawLine = (
    page: PDFPage,
    p: Prepared,
    line: Atom[],
    x: number,
    y: number,
    width: number,
  ) =>
    drawPart(() => {
      const used = line.reduce((sum, atom) => sum + atom.width, 0);
      if (p.phrase.alignment === 'RIGHT') x += width - used;
      if (p.phrase.alignment === 'CENTER') x += (width - used) / 2;
      // Draw runs rather than single glyphs: Unicode extraction and shaping stay intact.
      for (let i = 0; i < line.length;) {
        const atom = line[i]!;
        if (atom.graphic) {
          atom.graphic.draw(page, x, y);
          x += atom.width;
          i++;
          continue;
        }
        let text = '',
          advance = 0;
        while (i < line.length && !line[i]!.graphic && line[i]!.chunk === atom.chunk) {
          text += line[i]!.text;
          advance += line[i]!.width;
          i++;
        }
        if (text) {
          const custom = !Object.values(StandardFonts).includes(p.font.name as StandardFonts);
          const opts = {
            x,
            y,
            size: p.phrase.fontSize,
            font: p.font,
            color: color(atom.color),
            ...(custom && p.phrase.style.includes('ITALIC') ? { xSkew: degrees(12) } : {}),
          };
          page.drawText(text, opts);
          if (custom && p.phrase.style.includes('BOLD'))
            page.drawText(text, { ...opts, x: x + 0.25 });
          if (p.phrase.style === 'UNDERLINE')
            page.drawLine({
              start: { x, y: y - 1.5 },
              end: { x: x + advance, y: y - 1.5 },
              thickness: 0.5,
              color: color(atom.color),
            });
        }
        x += advance;
      }
    });
  const footerFont = def.pageNumbers ? await pdf.embedFont(StandardFonts.Helvetica) : undefined;
  const newPage = () => {
    if (pdf.getPageCount() >= 100)
      throw terminalHostError(new Error('PDFページ数の上限(100)を超えています。'));
    const page = pdf.addPage(def.page);
    let y = def.page[1] - top;
    if (headers.length === 1)
      page.drawLine({
        start: { x: left, y: y + headers[0]!.leading },
        end: { x: def.page[0] - right, y: y + headers[0]!.leading },
        thickness: 0.5,
      });
    for (const row of rows) {
      for (const [column, p] of row.cells.entries()) {
        const width = bodyWidth / (headerCount > 1 ? 2 : 1);
        p.drawings.forEach((drawing) => drawPart(() => drawing.draw(page, 0, 0)));
        p.lines.forEach((line, index) =>
          drawLine(page, p, line, left + column * width + 2, y - index * p.leading, width - 4),
        );
      }
      y -= row.height;
    }
    if (headers.length === 1)
      page.drawLine({
        start: { x: left, y: y + (headers[0]!.leading * 2) / 3 },
        end: { x: def.page[0] - right, y: y + (headers[0]!.leading * 2) / 3 },
        thickness: 0.5,
      });
    if (footerFont) {
      const text = '--' + pdf.getPageCount() + '--';
      page.drawText(text, {
        x: (def.page[0] - footerFont.widthOfTextAtSize(text, 12)) / 2,
        y: bottom,
        size: 12,
        font: footerFont,
      });
    }
    return page;
  };
  let page = newPage(),
    y = bodyTop,
    pendingPage = false;
  const advancePage = () => {
    page = newPage();
    y = bodyTop;
    pendingPage = false;
  };
  const drawParagraph = (p: Prepared) => {
    // A deferred native newPage has logically happened already. Absolute
    // geometry is drawn before paragraph admission; drain each drawing so an
    // ordinary refusal cannot hide a later trusted terminal cause.
    if (pendingPage) advancePage();
    p.drawings.forEach((drawing) => drawPart(() => drawing.draw(page, 0, 0)));
    // Paragraph entry checks an EMPTY current line (PdfDocument:509–519).
    // Unlike a populated line's flush, that may break before adding any content.
    if (y - 2 * p.leading <= limit) advancePage();
    for (const [index, line] of p.lines.entries()) {
      if (pendingPage) advancePage();
      const height = p.lineHeights[index]!;
      if (height + p.leading >= bodyTop - limit) throw new Error('PDF行がページ内に収まりません。');
      // carriageReturn:1233–1243 calls newPage on failed admission, but newPage
      // first flushes the populated current line onto the OLD page (:873,1300).
      // Defer creating the next page until it has content, avoiding a blank tail.
      const flushPage = y - height - p.leading <= limit;
      drawLine(
        page,
        p,
        line,
        left + p.phrase.left,
        // PdfDocument.flushLines:1324 moves the baseline by this line's height.
        y - height,
        bodyWidth - p.phrase.left - p.phrase.right,
      );
      y -= height;
      pendingPage = flushPage;
    }
    // Native addSpacing does nothing on the freshly opened empty next page.
    if (!pendingPage) y -= p.phrase.spacingAfter;
  };
  for (const p of prepared.filter((p) => p.phrase.block === 'PARAGRAPH'))
    drawPart(() => drawParagraph(p));
  for (const table of tables) {
    drawPart(() => {
      if ('captionOnly' in table) {
        drawParagraph(table.captionOnly);
        return;
      }
      if (pendingPage) advancePage();
      const height = (cells: Prepared[]) =>
        Math.max(...cells.map((p) => p.lines.length * p.leading)) + 4;
      const headingHeight = height(table.headings);
      if (headingHeight + 20 > bodyTop - limit)
        throw new Error('PDF表見出しがページ内に収まりません。');
      const drawCells = (
        cells: Prepared[],
        offsets: number[],
        counts: number[],
        rowHeight: number,
        shade = false,
      ) => {
        let x = left;
        cells.forEach((p, i) => {
          const width = table.widths[i]!;
          page.drawRectangle({
            x,
            y: y - rowHeight,
            width,
            height: rowHeight,
            borderWidth: 0.5,
            borderColor: rgb(0, 0, 0),
            ...(shade ? { color: rgb(0.9, 0.9, 0.9) } : {}),
          });
          if (offsets[i] === 0)
            p.drawings.forEach((drawing) => drawPart(() => drawing.draw(page, 0, 0)));
          p.lines
            .slice(offsets[i], offsets[i]! + counts[i]!)
            .forEach((line, n) =>
              drawLine(page, p, line, x + 2, y - 2 - p.ascent - n * p.leading, width - 4),
            );
          x += width;
        });
        y -= rowHeight;
      };
      const heading = () => {
        if (pendingPage) advancePage();
        drawCells(
          table.headings,
          table.headings.map(() => 0),
          table.headings.map((p) => p.lines.length),
          headingHeight,
          true,
        );
      };
      const captionHeight = table.caption
        ? table.caption.lineHeights.reduce((sum, height) => sum + height, 0) +
          table.caption.phrase.spacingAfter
        : 0;
      const first = table.rows[0] ?? table.total;
      const firstHeight = first
        ? Math.min(height(first), Math.max(...first.map((p) => p.leading)) + 4)
        : 0;
      if (captionHeight + headingHeight + firstHeight > bodyTop - limit)
        throw new Error('PDF表キャプション・見出しがページ内に収まりません。');
      if (y - captionHeight - headingHeight - firstHeight < limit) {
        page = newPage();
        y = bodyTop;
      }
      if (table.caption) drawParagraph(table.caption);
      heading();
      const allRows = [...table.rows, ...(table.total ? [table.total] : [])];
      for (const [index, cells] of allRows.entries()) {
        drawPart(() => {
          // Keep the last data row and total together when their combined height fits a page.
          const next = index === table.rows.length - 1 ? table.total : undefined;
          const together = height(cells) + (next ? height(next) : 0);
          if (y - together < limit && together + headingHeight <= bodyTop - limit) {
            page = newPage();
            y = bodyTop;
            heading();
          }
          const offsets = cells.map(() => 0);
          while (cells.some((p, i) => offsets[i]! < p.lines.length)) {
            const counts = cells.map((p, i) =>
              Math.min(
                p.lines.length - offsets[i]!,
                Math.max(0, Math.floor((y - limit - 4) / p.leading)),
              ),
            );
            if (cells.some((p, i) => offsets[i]! < p.lines.length && counts[i] === 0)) {
              if (y === bodyTop - headingHeight)
                throw new Error('PDF表の行・画像がページ内に収まりません。');
              page = newPage();
              y = bodyTop;
              heading();
              continue;
            }
            const rowHeight = Math.max(...cells.map((p, i) => counts[i]! * p.leading)) + 4;
            drawCells(cells, offsets, counts, rowHeight, index === table.rows.length);
            counts.forEach((n, i) => {
              offsets[i] = offsets[i]! + n;
            });
            if (cells.some((p, i) => offsets[i]! < p.lines.length)) {
              page = newPage();
              y = bodyTop;
              heading();
            }
          }
        });
      }
      y -= 6;
    });
  }
  for (const p of prepared.filter((p) => p.phrase.block === 'FOOTER'))
    drawPart(() => drawParagraph(p));
  // Preparation has drained and drawing is synchronous: a known resource
  // refusal must not start another potentially large serialization allocation.
  throwReportFailures(drawingFailures.filter(isTerminalHostError));
  let bytes: Uint8Array = new Uint8Array();
  try {
    bytes = await pdf.save({ useObjectStreams: false });
    if (bytes.length > 16 * 1024 * 1024)
      throw terminalHostError(new Error('PDF出力サイズの上限(16MB)を超えています。'));
  } catch (error) {
    drawingFailures.push(error);
  }
  throwReportFailures(drawingFailures);
  return bytes;
}
