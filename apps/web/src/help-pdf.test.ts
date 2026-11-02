// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
const getDocument = vi.hoisted(() => vi.fn());
vi.mock('pdfjs-dist', () => ({ getDocument, GlobalWorkerOptions: {} }));
vi.mock('pdfjs-dist/build/pdf.worker.mjs', () => ({ WorkerMessageHandler: {} }));
import { renderHelpPdf } from './help-pdf';

afterEach(() => {
  vi.restoreAllMocks();
  getDocument.mockReset();
  vi.unstubAllGlobals();
});
function setup() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('', { status: 404 })),
  );
  const commonObjs = new Map<string, unknown>();
  const page = {
    commonObjs,
    getOperatorList: vi.fn(async () => ({})),
    getTextContent: async () => ({ items: [{ str: '日本語' }] }),
    getViewport: () => ({ width: 300, height: 180 }),
    render: vi.fn(() => ({ promise: Promise.resolve() })),
    getAnnotations: async () => [],
    cleanup: vi.fn(),
  };
  const destroy = vi.fn(async () => {});
  getDocument.mockReturnValue({
    promise: Promise.resolve({ numPages: 1, getPage: async () => page }),
    destroy,
  });
  return { page, commonObjs, destroy };
}
for (const kind of ['CMap', 'font'] as const)
  test(`PDF.js swallowed missing ${kind} refuses the document instead of publishing blank glyphs`, async () => {
    const { page, destroy } = setup();
    page.getOperatorList.mockImplementation(async () => {
      const options = getDocument.mock.calls[0]![0];
      const factory =
        kind === 'CMap' ? new options.CMapReaderFactory() : new options.StandardFontDataFactory();
      // Model PDF.js's deliberate catch-and-fallback, not an uncaught rejection.
      await factory
        .fetch(kind === 'CMap' ? { name: 'UniJIS-UTF16-H' } : { filename: 'required.pfb' })
        .catch(() => {});
      return {};
    });
    await expect(renderHelpPdf('AA==', new AbortController().signal)).rejects.toThrow(
      kind === 'CMap' ? 'UniJIS-UTF16-H' : 'required.pfb',
    );
    expect(page.render).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledOnce();
    expect(getDocument.mock.calls[0]![0]).toMatchObject({
      useWorkerFetch: false,
      cMapPacked: true,
      useSystemFonts: false,
      isEvalSupported: false,
      stopAtErrors: true,
    });
  });

test('bundled factories load only fixed application-origin resources with no cookies or redirects', async () => {
  const { page } = setup();
  const fetcher = vi.fn(
    async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'content-type': 'application/octet-stream' },
      }),
  );
  vi.stubGlobal('fetch', fetcher);
  page.getOperatorList.mockImplementation(async () => {
    const options = getDocument.mock.calls[0]![0];
    expect(options.cMapUrl).toBe(location.origin + '/assets/vendor/pdfjs/4.8.69/cmaps/');
    expect(options.standardFontDataUrl).toBe(
      location.origin + '/assets/vendor/pdfjs/4.8.69/standard_fonts/',
    );
    const map = await new options.CMapReaderFactory().fetch({ name: 'UniJIS-UTF16-H' });
    expect(map).toEqual({ cMapData: new Uint8Array([1, 2, 3]), isCompressed: true });
    await new options.StandardFontDataFactory().fetch({ filename: 'LiberationSans-Regular.ttf' });
    return {};
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    {} as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AA==');
  const result = await renderHelpPdf('AA==', new AbortController().signal);
  expect(result.html).toContain('日本語');
  expect(fetcher).toHaveBeenCalledTimes(2);
  for (const [url, init] of fetcher.mock.calls as unknown as [URL, RequestInit][]) {
    expect(url.origin).toBe(location.origin);
    expect(url.pathname).toMatch(/^\/assets\/vendor\/pdfjs\/4.8.69\//);
    expect(init).toMatchObject({
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
  }
});

test('resource traversal is refused before any request', async () => {
  const { page } = setup();
  page.getOperatorList.mockImplementation(async () => {
    const options = getDocument.mock.calls[0]![0];
    await new options.CMapReaderFactory().fetch({ name: '../../private' }).catch(() => {});
    return {};
  });
  await expect(renderHelpPdf('AA==', new AbortController().signal)).rejects.toThrow('CMap:');
  expect(fetch).not.toHaveBeenCalled();
});

test('a static HTML fallback is not interpreted as CMap bytes or an apparently successful page', async () => {
  const { page } = setup();
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response('<html>app entry</html>', { headers: { 'content-type': 'text/html' } }),
    ),
  );
  page.getOperatorList.mockImplementation(async () => {
    const options = getDocument.mock.calls[0]![0];
    await new options.CMapReaderFactory().fetch({ name: 'UniJIS-UTF16-H' }).catch(() => {});
    return {};
  });
  await expect(renderHelpPdf('AA==', new AbortController().signal)).rejects.toThrow('不完全な表示');
  expect(page.render).not.toHaveBeenCalled();
});

test('an ErrorFont common object is not treated as successful empty text', async () => {
  const { page, commonObjs, destroy } = setup();
  commonObjs.set('document_font', 'Font conversion failed');
  await expect(renderHelpPdf('AA==', new AbortController().signal)).rejects.toThrow('フォント');
  expect(page.render).not.toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
});

test('a late ErrorFont resolved during rendering still prevents raster publication', async () => {
  const { page, commonObjs } = setup();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    {} as CanvasRenderingContext2D,
  );
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
    .mockReturnValue('data:image/png;base64,AA==');
  page.render.mockImplementation(() => {
    commonObjs.set('document_font', 'late font conversion failure');
    return { promise: Promise.resolve() };
  });
  await expect(renderHelpPdf('AA==', new AbortController().signal)).rejects.toThrow('フォント');
  expect(encode).not.toHaveBeenCalled();
});

test('resolved font objects retain script-free raster rendering and cleanup', async () => {
  const { page, commonObjs, destroy } = setup();
  commonObjs.set('document_font', { loadedName: 'embedded_font' });
  page.getTextContent = async () => ({
    items: [{ str: '日本語 </pre><script>parent.stolen=true</script>' }],
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    {} as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AA==');
  const result = await renderHelpPdf('AA==', new AbortController().signal);
  expect(result.html).toContain('PDF page 1');
  expect(result.html).toContain("default-src 'none'");
  expect(result.html).toContain('日本語 &lt;/pre&gt;&lt;script&gt;');
  expect(result.html).not.toContain('<script>');
  expect(page.render).toHaveBeenCalledOnce();
  expect(page.cleanup).toHaveBeenCalledOnce();
  expect(destroy).toHaveBeenCalledOnce();
});
