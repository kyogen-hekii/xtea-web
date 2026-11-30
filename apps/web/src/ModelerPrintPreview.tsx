import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { LiveStatus, Modal, ScrollRegion } from './components';
import { errorMessage } from './api';
import {
  captionHeight,
  paperSizes,
  printMargin,
  printTiles,
  type Paper,
  type PrintBounds,
} from './modeler-print-layout';
import './modeler-print.css';

export type ModelerPrintScene = { title: string; bounds: PrintBounds; drawing: ReactNode };

export function ModelerPrintPreview({
  scene,
  onClose,
}: {
  scene: ModelerPrintScene;
  onClose: () => void;
}) {
  const id = useId();
  const [paper, setPaper] = useState<Paper>('A4');
  const [landscape, setLandscape] = useState(true);
  const [scale, setScale] = useState('100');
  const [error, setError] = useState('');
  const [printing, setPrinting] = useState(false);
  const contents = useRef<HTMLDivElement>(null);
  const activeFrame = useRef<HTMLIFrameElement>(null);
  const printButton = useRef<HTMLButtonElement>(null);
  useEffect(
    () => () => {
      activeFrame.current?.remove();
      activeFrame.current = null;
    },
    [],
  );
  let layout: ReturnType<typeof printTiles> | undefined;
  let invalid = '';
  try {
    layout = printTiles(scene.bounds, paper, landscape, scale === 'fit' ? 'fit' : Number(scale));
  } catch (cause) {
    invalid = errorMessage(cause);
  }

  async function print() {
    if (!layout || !contents.current || activeFrame.current) return;
    setPrinting(true);
    setError('');
    const frame = document.createElement('iframe');
    frame.title = '印刷用ページ';
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    frame.className = 'modeler-print-frame';
    document.body.append(frame);
    activeFrame.current = frame;
    const remove = () => {
      if (activeFrame.current !== frame) return;
      const active = document.activeElement;
      frame.remove();
      activeFrame.current = null;
      setPrinting(false);
      if (active === frame || active === document.body) printButton.current?.focus();
    };
    try {
      const target = frame.contentDocument;
      const output = frame.contentWindow;
      if (!target || !output) throw new Error('印刷ページを開けません。');
      target.title = scene.title;
      const style = target.createElement('style');
      style.textContent = `@page { size: ${layout.mmWidth}mm ${layout.mmHeight}mm; margin: ${printMargin}mm; }
        body { margin: 0; color: black; font: 14px sans-serif; }
        .modeler-print-caption { height: ${captionHeight}px; display: flex; justify-content: space-between; gap: 12px; white-space: nowrap; overflow: hidden; }
        .modeler-print-page { width: ${layout.width}px; height: ${Math.floor(layout.height + captionHeight)}px; break-inside: avoid; overflow: hidden; }
        .modeler-print-page + .modeler-print-page { break-before: page; }
        .modeler-print-page svg { display: block; overflow: hidden; }
        * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }`;
      target.head.append(style);
      const clone = target.importNode(contents.current, true);
      target.body.append(clone);
      // Ensure the cloned raster resources are ready before the native print dialog.
      await Promise.all(
        [...clone.querySelectorAll('image')].map(async (node) => {
          const url = node.getAttribute('href');
          if (!url) throw new Error('印刷画像がありません。');
          const image = new Image();
          image.src = url;
          await image.decode();
        }),
      );
      await target.fonts.ready;
      if (activeFrame.current !== frame) return;
      output.addEventListener('afterprint', remove, { once: true });
      output.focus();
      output.print();
      // Keep the document alive for browsers that return before the dialog closes.
    } catch (cause) {
      if (activeFrame.current === frame) setError(errorMessage(cause));
      remove();
    }
  }

  return (
    <Modal title="印刷プレビュー" onClose={onClose}>
      <div className="system-editor">
        <div className="studio-toolbar">
          <label>
            用紙{' '}
            <select
              value={paper}
              onChange={(e) => setPaper(e.target.value as Paper)}
              disabled={printing}
            >
              {Object.keys(paperSizes).map((size) => (
                <option key={size}>{size}</option>
              ))}
            </select>
          </label>
          <label>
            方向{' '}
            <select
              value={landscape ? 'landscape' : 'portrait'}
              onChange={(e) => setLandscape(e.target.value === 'landscape')}
              disabled={printing}
            >
              <option value="landscape">横</option>
              <option value="portrait">縦</option>
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={scale === 'fit'}
              onChange={(e) => setScale(e.target.checked ? 'fit' : '100')}
              disabled={printing}
            />{' '}
            1枚に収める
          </label>
          <label>
            縮尺 (%){' '}
            <input
              type="number"
              value={scale === 'fit' ? '' : scale}
              min={10}
              max={300}
              step={1}
              onChange={(e) => setScale(e.target.value)}
              disabled={scale === 'fit' || printing}
            />
          </label>
          <button
            className="button primary"
            ref={printButton}
            disabled={!layout}
            aria-disabled={printing || undefined}
            onClick={() => void print()}
          >
            プレビューを印刷
          </button>
        </div>
        <LiveStatus message={printing ? '印刷ページを準備しています…' : ''} />
        {(invalid || error) && <p role="alert">{invalid || error}</p>}
        {layout && (
          <>
            <p role="status">
              {scene.title} · {layout.tiles.length} ページ
            </p>
            <ScrollRegion className="modeler-print-view" label="印刷ページ">
              <div ref={contents}>
                <svg width={0} height={0} style={{ position: 'absolute' }} aria-hidden="true">
                  <defs>
                    <g id={id}>{scene.drawing}</g>
                  </defs>
                </svg>
                {layout.tiles.map((tile, i) => (
                  <section
                    className="modeler-print-page"
                    key={i}
                    style={{ width: layout.width }}
                    aria-label={`${i + 1} ページ目`}
                  >
                    <header className="modeler-print-caption" style={{ height: captionHeight }}>
                      <span>{scene.title}</span>
                      <span>
                        {i + 1} / {layout.tiles.length}
                      </span>
                    </header>
                    <svg
                      width={layout.width}
                      height={Math.floor(layout.height) - 1}
                      viewBox={`${tile.x} ${tile.y} ${tile.width} ${tile.height}`}
                      preserveAspectRatio="none"
                      aria-label={`${scene.title}: ${i + 1}`}
                      role="img"
                    >
                      <use href={`#${id}`} />
                    </svg>
                  </section>
                ))}
              </div>
            </ScrollRegion>
          </>
        )}
      </div>
    </Modal>
  );
}
