import { useEffect, useRef, useState } from 'react';
import { errorMessage } from './api';
import { LiveStatus, Modal, ScrollRegion } from './components';
import { paperSizes, pixelsPerMm, printMargin, type Paper } from './modeler-print-layout';
import type { ContentPreview } from './project-content';
import './modeler-print.css';

export function htmlPrintFit(paper: Paper, landscape: boolean, width: number, height: number) {
  const [a, b] = paperSizes[paper];
  const availableWidth = ((landscape ? b : a) - 2 * printMargin) * pixelsPerMm;
  const availableHeight = ((landscape ? a : b) - 2 * printMargin) * pixelsPerMm;
  if (![width, height].every((n) => Number.isFinite(n) && n > 0))
    throw new Error('HTMLの印刷範囲を計測できません。');
  const percent = Math.min(
    100,
    Math.floor(99 * Math.min(availableWidth / width, availableHeight / height)),
  );
  if (percent < 10)
    throw new Error(
      '用紙に収まる縮尺が10%未満です。用紙を変更するか複数ページで印刷してください。',
    );
  return percent;
}

export function htmlPrintSheet(
  paper: Paper,
  landscape: boolean,
  scale: number,
  reflowWidth?: number,
) {
  if (!Number.isFinite(scale) || scale < 10 || scale > 300)
    throw new Error('縮尺は10～300%を指定してください。');
  const [a, b] = paperSizes[paper];
  return `@page { size: ${landscape ? b : a}mm ${landscape ? a : b}mm; margin: ${printMargin}mm; }
    @media print { html { zoom: ${scale / 100} !important; ${reflowWidth ? `width: ${reflowWidth}px !important;` : ''} } }
    * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }`;
}

export function printableProjectHtml(preview: ContentPreview | undefined, file: string) {
  return preview?.reference.status === 'asset' &&
    preview.reference.path === file &&
    !preview.errors.length
    ? preview.html
    : undefined;
}

export function tiledHtmlPrint(
  html: string,
  paper: Paper,
  landscape: boolean,
  scalePercent: number,
  viewport: [number, number],
  content: [number, number],
) {
  const [a, b] = paperSizes[paper];
  const [w, h] = landscape ? [b, a] : [a, b];
  const width = Math.floor((w - 2 * printMargin) * pixelsPerMm) - 1;
  const height = Math.floor((h - 2 * printMargin) * pixelsPerMm) - 1;
  if (!Number.isFinite(scalePercent) || scalePercent < 10 || scalePercent > 300)
    throw new Error('縮尺は10～300%を指定してください。');
  if (![...viewport, ...content].every((value) => Number.isFinite(value) && value > 0))
    throw new Error('HTMLの印刷範囲を計測できません。');
  const scale = scalePercent / 100;
  const columns = Math.ceil((content[0] * scale) / width);
  const rows = Math.ceil((content[1] * scale) / height);
  const count = columns * rows;
  if (count > 60 || new TextEncoder().encode(html).length * count > 12_000_000)
    throw new Error('HTMLの固定ページが出力上限を超えています。縮尺を小さくしてください。');
  // Embed the original safe snapshot. Inner document styles cannot affect the sheet boxes.
  const source = html.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const pages = Array.from({ length: count }, (_, i) => {
    const x = (i % columns) * width;
    const y = Math.floor(i / columns) * height;
    // Expand the inner frame vertically only as far as the slice requires. The
    // bounded mode refuses viewport-relative layouts in the UI before generating tiles.
    return `<section aria-label="${i + 1} / ${count}" style="width:${width}px;height:${height}px"><iframe title="${i + 1} / ${count}" tabindex="-1" sandbox="allow-same-origin" srcdoc="${source}" scrolling="no" style="border:0;position:absolute;left:${-x}px;top:${-y}px;width:${viewport[0]}px;height:${content[1]}px;transform:scale(${scale});transform-origin:0 0"></iframe></section>`;
  });
  return {
    count,
    html: `<!doctype html><html lang="ja"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src 'self' about:; base-uri 'none'"><style>@page{size:${w}mm ${h}mm;margin:${printMargin}mm}body{margin:0;background:#ddd}section{position:relative;overflow:hidden;background:white;margin:0 auto 8px}*{print-color-adjust:exact;-webkit-print-color-adjust:exact}@media print{body,section{margin:0;background:white}section:not(:last-child){break-after:page}}</style>${pages.join('')}</html>`,
  };
}

/** Browser pagination of a sanitized, self-contained project preview. The print
 * frame allows the parent to print/measure, but never enables scripts or forms. */
export function ModelerHtmlPrint({ preview, file }: { preview?: ContentPreview; file: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [paper, setPaper] = useState<Paper>('A4');
  const [landscape, setLandscape] = useState(false);
  const [scale, setScale] = useState('100');
  const [fit, setFit] = useState(false);
  const [fixed, setFixed] = useState(false);
  const [paperWidth, setPaperWidth] = useState(false);
  const [short, long] = paperSizes[paper];
  const widthAtScale = Math.floor(((landscape ? long : short) - 2 * printMargin) * pixelsPerMm) - 1;
  const zoom = Number(scale) / 100;
  const viewportWidth =
    fixed && paperWidth && Number.isFinite(zoom) && zoom >= 0.1 && zoom <= 3
      ? Math.floor(widthAtScale / zoom)
      : undefined;
  const [tiles, setTiles] = useState<ReturnType<typeof tiledHtmlPrint>>();
  const [tilesLoaded, setTilesLoaded] = useState(false);
  const sheets = useRef<HTMLIFrameElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const html = printableProjectHtml(preview, file);
  useEffect(() => setLoaded(false), [html]);
  useEffect(() => {
    setTiles(undefined);
    setTilesLoaded(false);
    setError('');
  }, [paper, landscape, scale, fixed, paperWidth, html, open]);
  async function prepareTiles() {
    const target = frame.current?.contentDocument;
    if (!target || !html || busy) return;
    setBusy(true);
    setError('');
    setTiles(undefined);
    setTilesLoaded(false);
    try {
      await Promise.all([...target.images].map((image) => image.decode()));
      await target.fonts.ready;
      if (frame.current?.contentDocument !== target) return;
      const root = target.documentElement;
      const width = root.clientWidth;
      const scrollWidth = Math.max(root.scrollWidth, target.body?.scrollWidth ?? 0);
      // Expanding the inner frame in the paged output must not reflow the measured HTML.
      if (
        scrollWidth > width ||
        /@(?:media|container)\b|\d(?:d|s|l)?v(?:h|w|i|b|min|max)\b|position\s*:\s*(?:fixed|sticky)|(?:^|[;{])\s*(?:min-|max-)?height\s*:[^;{}]*%/i.test(
          [...target.querySelectorAll('style, [style]')]
            .map((node) => node.getAttribute('style') ?? node.textContent)
            .join('\n'),
        )
      )
        throw new Error(
          '固定ページは横にあふれるHTMLやビューポートに依存するレイアウトに対応していません。用紙幅を選ぶか、ブラウザー改ページを選択してください。',
        );
      setTiles(
        tiledHtmlPrint(
          html,
          paper,
          landscape,
          Number(scale),
          [width, root.clientHeight],
          [scrollWidth, Math.max(root.scrollHeight, target.body?.scrollHeight ?? 0)],
        ),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  function restorePrintFocus(trigger: HTMLButtonElement, target: HTMLIFrameElement) {
    const active = window.document.activeElement;
    if (trigger.isConnected && (active === target || active === window.document.body))
      trigger.focus({ preventScroll: true });
  }
  async function print(trigger: HTMLButtonElement) {
    const current = frame.current;
    const target = current?.contentDocument;
    const output = current?.contentWindow;
    if (!target || !output || !html || !loaded || busy) return;
    setError('');
    setBusy(true);
    const style = target.createElement('style');
    const done = () => {
      style.remove();
      if (frame.current === current) {
        setBusy(false);
        restorePrintFocus(trigger, current);
      }
    };
    try {
      await Promise.all([...target.images].map((image) => image.decode()));
      await target.fonts.ready;
      if (frame.current !== current || current.contentDocument !== target) return done();
      const root = target.documentElement;
      const width = Math.max(root.scrollWidth, target.body?.scrollWidth ?? 0);
      const height = Math.max(root.scrollHeight, target.body?.scrollHeight ?? 0);
      style.textContent = fit
        ? htmlPrintSheet(
            paper,
            landscape,
            htmlPrintFit(paper, landscape, width, height),
            root.clientWidth,
          )
        : htmlPrintSheet(paper, landscape, Number(scale));
      target.head.append(style);
      output.addEventListener('afterprint', done, { once: true });
      output.focus();
      output.print();
    } catch (cause) {
      output.removeEventListener('afterprint', done);
      if (frame.current === current) setError(errorMessage(cause));
      done();
    }
  }
  return (
    <>
      <button
        className="button secondary"
        disabled={!html}
        onClick={() => {
          setLoaded(false);
          setError('');
          setBusy(false);
          setOpen(true);
        }}
      >
        HTMLの印刷設定
      </button>
      {!html && <small>印刷できるのは読み込みエラーのないプロジェクト内のHTMLのみです。</small>}
      {open && html && (
        <Modal title="HTMLの印刷" onClose={() => setOpen(false)}>
          <div className="system-editor">
            <fieldset disabled={busy}>
              <label>
                用紙{' '}
                <select value={paper} onChange={(e) => setPaper(e.target.value as Paper)}>
                  {Object.keys(paperSizes).map((key) => (
                    <option key={key}>{key}</option>
                  ))}
                </select>
              </label>
              <label>
                方向{' '}
                <select
                  value={landscape ? 'landscape' : 'portrait'}
                  onChange={(e) => setLandscape(e.target.value === 'landscape')}
                >
                  <option value="portrait">縦</option>
                  <option value="landscape">横</option>
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={fit}
                  disabled={fixed}
                  onChange={(e) => setFit(e.target.checked)}
                />{' '}
                1ページに合わせる
              </label>
              <label>
                縮尺 (%){' '}
                <input
                  type="number"
                  disabled={fit}
                  min={10}
                  max={300}
                  value={scale}
                  onChange={(e) => setScale(e.target.value)}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={fixed}
                  onChange={(e) => {
                    setFixed(e.target.checked);
                    if (e.target.checked) setFit(false);
                  }}
                />{' '}
                固定ページ分割
              </label>
              {fixed && (
                <label>
                  <input
                    type="checkbox"
                    checked={paperWidth}
                    onChange={(e) => setPaperWidth(e.target.checked)}
                  />{' '}
                  用紙幅でHTMLをレイアウト
                </label>
              )}
            </fieldset>
            <p className="muted">
              改ページと最終レイアウトはブラウザーの印刷プレビューで確認できます。
            </p>
            {error && <p role="alert">{error}</p>}
            <LiveStatus
              message={
                busy
                  ? '印刷内容を準備しています…'
                  : tiles
                    ? `固定ページ: ${tiles.count} ページ（画面レイアウトの分割）`
                    : loaded
                      ? 'HTML印刷対象を読み込みました。'
                      : ''
              }
            />
            <ScrollRegion label="HTML印刷プレビューのスクロール">
              <iframe
                ref={frame}
                title="HTML印刷対象"
                tabIndex={-1}
                sandbox="allow-same-origin allow-modals"
                referrerPolicy="no-referrer"
                srcDoc={html}
                onLoad={() => setLoaded(true)}
                style={{
                  width: viewportWidth === undefined ? '100%' : viewportWidth + 2,
                  boxSizing: 'border-box',
                  minHeight: 260,
                  border: '1px solid #999',
                }}
              />
            </ScrollRegion>
            {fixed ? (
              <>
                <button
                  className="button secondary"
                  aria-disabled={!loaded || busy}
                  onClick={() => {
                    if (loaded && !busy) void prepareTiles();
                  }}
                >
                  固定ページを計算
                </button>
                {tiles && (
                  <>
                    <iframe
                      ref={sheets}
                      title="固定ページのプレビュー"
                      tabIndex={-1}
                      srcDoc={tiles.html}
                      sandbox="allow-same-origin allow-modals"
                      referrerPolicy="no-referrer"
                      onLoad={() => setTilesLoaded(true)}
                      style={{ width: '100%', minHeight: 500 }}
                    />
                    <button
                      className="button primary"
                      disabled={!tilesLoaded || busy}
                      onClick={(event) => {
                        const target = sheets.current;
                        const output = target?.contentWindow;
                        if (!target || !output) return;
                        const trigger = event.currentTarget;
                        output.addEventListener(
                          'afterprint',
                          () => restorePrintFocus(trigger, target),
                          { once: true },
                        );
                        output.print();
                      }}
                    >
                      固定ページを印刷
                    </button>
                  </>
                )}
              </>
            ) : (
              <button
                className="button primary"
                aria-disabled={!loaded || busy}
                onClick={(event) => void print(event.currentTarget)}
              >
                HTMLを印刷
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
