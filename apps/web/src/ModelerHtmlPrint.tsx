import { useEffect, useRef, useState } from 'react';
import { errorMessage } from './api';
import { Modal } from './components';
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
  const frame = useRef<HTMLIFrameElement>(null);
  const html = printableProjectHtml(preview, file);
  useEffect(() => setLoaded(false), [html]);
  async function print() {
    const current = frame.current;
    const target = current?.contentDocument;
    const output = current?.contentWindow;
    if (!target || !output || !html || !loaded || busy) return;
    setError('');
    setBusy(true);
    const style = target.createElement('style');
    const done = () => {
      style.remove();
      if (frame.current === current) setBusy(false);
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
                <input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} />{' '}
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
            </fieldset>
            <p className="muted">
              改ページと最終レイアウトはブラウザーの印刷プレビューで確認できます。
            </p>
            {error && <p role="alert">{error}</p>}
            <iframe
              ref={frame}
              title="HTML印刷対象"
              sandbox="allow-same-origin allow-modals"
              referrerPolicy="no-referrer"
              srcDoc={html}
              onLoad={() => setLoaded(true)}
              style={{ width: '100%', minHeight: 260, border: '1px solid #999' }}
            />
            <button
              className="button primary"
              disabled={!loaded || busy}
              onClick={() => void print()}
            >
              HTMLを印刷
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
