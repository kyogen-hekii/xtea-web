import { useEffect, useRef, useState } from 'react';
import {
  flowPrintPages,
  flowSlide,
  flowSlideCount,
  type BusinessFlow,
  type FlowBox,
  type ModelDocument,
} from '@xtea/model';
import { FlowCanvas } from './ModelerFlowCanvas';

export function FlowPrint({
  document,
  flow,
  bounds,
}: {
  document: ModelDocument;
  flow: BusinessFlow;
  bounds: FlowBox;
}) {
  const [paper, setPaper] = useState<'A4' | 'Letter'>('A4');
  const [landscape, setLandscape] = useState(true);
  const [mode, setMode] = useState('fit');
  const [error, setError] = useState('');
  const preview = useRef<HTMLDivElement>(null);
  const clearPrint = useRef<() => void>(undefined);
  const printButton = useRef<HTMLButtonElement>(null);
  useEffect(() => () => clearPrint.current?.(), []);
  let pages: { bounds: FlowBox; slide?: number }[] = [];
  let layoutError = '';
  try {
    if (mode === 'slides') {
      const count = flowSlideCount(flow);
      if (!count) throw new Error('スライドに表示する要素がありません');
      pages = Array.from({ length: count }, (_, index) => ({ bounds, slide: index + 1 }));
    } else
      pages = flowPrintPages(bounds, paper, landscape, mode === 'tile').map((bounds) => ({
        bounds,
      }));
  } catch (e) {
    layoutError = (e as Error).message;
  }

  function print() {
    if (!preview.current || !pages.length) return;
    setError('');
    clearPrint.current?.();
    const frame = window.document.createElement('iframe');
    frame.title = '業務フロー印刷';
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    // Safari needs a layout box; do not use display:none.
    frame.style.cssText =
      'position:fixed;inset:auto auto 0 0;width:1px;height:1px;opacity:0;border:0;pointer-events:none';
    window.document.body.append(frame);
    const listeners = new AbortController();
    const remove = () => {
      listeners.abort();
      frame.remove();
      if (clearPrint.current === remove) clearPrint.current = undefined;
    };
    clearPrint.current = remove;
    try {
      const target = frame.contentDocument;
      const view = frame.contentWindow;
      if (!target || !view || typeof view.print !== 'function')
        throw new Error('ブラウザーの印刷を使用できません');
      target.title = flow.area.attributes.Name || '業務フロー';
      const style = target.createElement('style');
      style.textContent = `@page{size:${paper} ${landscape ? 'landscape' : 'portrait'};margin:12mm}
        *{box-sizing:border-box}body{margin:0;color:#182c47;font:12px sans-serif}
        article{break-after:page;break-inside:avoid} article:last-child{break-after:auto}
        h3{margin:0 0 2mm;line-height:7mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        svg{display:block;width:100%;height:${(paper === 'A4' ? (landscape ? 210 : 297) : landscape ? 215.9 : 279.4) - 36}mm;print-color-adjust:exact}`;
      target.head.append(style);
      for (const page of preview.current.children)
        target.body.append(target.importNode(page, true));
      const listenerOptions = { once: true, signal: listeners.signal };
      const finish = () => {
        if (clearPrint.current !== remove) return;
        const active = window.document.activeElement;
        remove();
        if (active === frame || active === window.document.body) printButton.current?.focus();
      };
      view.addEventListener('afterprint', finish, listenerOptions);
      // Some engines omit afterprint on cancellation. Remove the finished preview
      // when the user returns to this page, or at the next print/unmount.
      window.addEventListener(
        'focus',
        () => {
          window.setTimeout(finish, 1000);
        },
        listenerOptions,
      );
      view.focus();
      view.print();
    } catch (e) {
      remove();
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <section aria-label="業務フロー印刷プレビュー">
      <div className="actions">
        <label>
          用紙{' '}
          <select
            value={paper}
            onChange={(e) => setPaper(e.target.value === 'Letter' ? 'Letter' : 'A4')}
          >
            <option>A4</option>
            <option>Letter</option>
          </select>
        </label>
        <label>
          向き{' '}
          <select
            value={landscape ? 'landscape' : 'portrait'}
            onChange={(e) => setLandscape(e.target.value === 'landscape')}
          >
            <option value="landscape">横</option>
            <option value="portrait">縦</option>
          </select>
        </label>
        <label>
          ページ設定{' '}
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="fit">全体を 1 ページに収める</option>
            <option value="tile">実寸で分割</option>
            <option value="slides">スライドごとに 1 ページ</option>
          </select>
        </label>
        <button ref={printButton} type="button" disabled={!pages.length} onClick={print}>
          印刷 / PDF を保存
        </button>
      </div>
      {(layoutError || error) && <p role="alert">{layoutError || error}</p>}
      <div className="flow-print-pages" ref={preview}>
        {pages.map((page, index) => (
          <article key={index}>
            <h3>
              {flow.area.attributes.Name || '業務フロー'} — {index + 1}/{pages.length}
              {page.slide && `（スライド ${page.slide}）`}
            </h3>
            <FlowCanvas
              document={document}
              flow={flow}
              view={page.slide ? flowSlide(flow, page.slide) : flow}
              bounds={page.bounds}
            />
          </article>
        ))}
      </div>
    </section>
  );
}
