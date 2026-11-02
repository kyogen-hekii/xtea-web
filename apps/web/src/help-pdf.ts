import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import { WorkerMessageHandler } from 'pdfjs-dist/build/pdf.worker.mjs';
type HelpLink = { label: string; href: string };

// Bundle the parser rather than fetching a worker URL from the document. PDF
// actions/JavaScript are never executed. No PDF font, image or link can fetch
// a network resource. Only rasterized pages enter the opaque sandbox.
Object.assign(globalThis, { pdfjsWorker: { WorkerMessageHandler } });
GlobalWorkerOptions.workerSrc = '';
export async function renderHelpPdf(base64: string, signal: AbortSignal) {
  // These bases belong to the application, never to a HelpURL or iframe/blob.
  const cMapUrl = new URL('/assets/vendor/pdfjs/4.8.69/cmaps/', location.origin).href;
  const standardFontDataUrl = new URL(
    '/assets/vendor/pdfjs/4.8.69/standard_fonts/',
    location.origin,
  ).href;
  const missing = new Set<string>();
  const load = async (base: string, name: string, label: string) => {
    try {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) throw Error('Invalid PDF resource name');
      const response = await fetch(new URL(name, base), {
        signal,
        mode: 'same-origin',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok || /html|json/i.test(response.headers.get('content-type') ?? ''))
        throw Error('PDF resource is unavailable');
      const data = new Uint8Array(await response.arrayBuffer());
      if (!data.length || data.length > 8 * 1024 * 1024) throw Error('Invalid PDF resource size');
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      return data;
    } catch (error) {
      missing.add(label);
      throw error;
    }
  };
  // PDF.js can swallow fetch/font errors into empty glyphs. Retain the per-read
  // failure journal and reject the whole document before publishing pages.
  class CMaps {
    async fetch({ name }: { name: string }) {
      return {
        cMapData: await load(cMapUrl, name + '.bcmap', 'CMap: ' + name),
        isCompressed: true,
      };
    }
  }
  class StandardFonts {
    async fetch({ filename }: { filename: string }) {
      if (!/\.(?:pfb|ttf)$/.test(filename)) {
        missing.add('font: ' + filename);
        throw Error('Unsupported font resource');
      }
      return load(standardFontDataUrl, filename, 'font: ' + filename);
    }
  }
  const checkResources = (objects: Iterable<unknown[]>) => {
    if (missing.size)
      throw Error(
        'ヘルプPDFに必要な資料を利用できません（' +
          [...missing].slice(0, 10).join(', ') +
          '）。不完全な表示を避けるため表示を中止しました。資料をダウンロードしてください。',
      );
    // Pinned PDF.js 4.8.69 resolves a failed Font common object to an error
    // string, not a FontFaceObject (api commonobj handler). Never paint it as
    // an apparently successful page with empty glyphs.
    for (const [, resource] of objects)
      if (typeof resource === 'string')
        throw Error(
          'ヘルプPDFのフォントを読み込めないため表示を中止しました: ' + resource.slice(0, 500),
        );
  };
  const task = getDocument({
    data: Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)),
    isEvalSupported: false,
    useWorkerFetch: false,
    cMapUrl,
    cMapPacked: true,
    standardFontDataUrl,
    CMapReaderFactory: CMaps,
    StandardFontDataFactory: StandardFonts,
    useSystemFonts: false,
    // Browser font rendering is required for non-embedded standard-font
    // system fallbacks. Forcing outline-only rendering silently loses these
    // glyphs because no outline data exists. Embedded fonts remain data-only;
    // eval/actions and all external resource fetches stay disabled.
    disableFontFace: false,
    stopAtErrors: true,
    maxImageSize: 16_000_000,
  });
  const abort = () => {
    void task.destroy();
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const pdf = await task.promise;
    if (pdf.numPages > 100)
      throw Error('ヘルプPDFは100ページまで表示できます。資料をダウンロードしてください。');
    const links: HelpLink[] = [];
    const images: string[] = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const page = await pdf.getPage(index);
      await page.getOperatorList();
      checkResources(page.commonObjs);
      const textContent = await page.getTextContent();
      const text = textContent.items.map((item) => ('str' in item ? item.str : '')).join('\n');
      checkResources(page.commonObjs);
      const original = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: Math.min(1.5, 1600 / Math.max(original.width, original.height)),
      });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
      checkResources(page.commonObjs);
      images.push(
        `<section><img id="help-anchor-page=${index}" alt="PDF page ${index}" src="${canvas.toDataURL('image/png')}"><details><summary>PDFテキスト ${index}</summary><pre>${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</pre></details></section>`,
      );
      canvas.width = canvas.height = 0;
      for (const annotation of await page.getAnnotations()) {
        const href = annotation.unsafeUrl ?? annotation.url;
        if (typeof href === 'string') links.push({ label: `ページ ${index}: ${href}`, href });
      }
      page.cleanup();
    }
    return {
      html:
        "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\"><style>body{margin:0;background:#ddd}img{display:block;max-width:100%;margin:auto auto 8px}</style>" +
        images.join(''),
      links,
    };
  } finally {
    signal.removeEventListener('abort', abort);
    await task.destroy();
  }
}
