// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { RuntimeMenuHelp } from './RuntimeMenuHelp';
import { passiveHelpHtml } from './HelpViewer';
vi.mock('./components', () => ({
  Modal: ({ children, title }: { children: React.ReactNode; title: string }) => (
    <div role="dialog" aria-label={title}>
      {children}
    </div>
  ),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const doc = (html = '<h1>Guide</h1>') => ({
  kind: 'document',
  token: 'cursor',
  name: 'guide.html',
  mime: 'text/html',
  base64: btoa(html),
});

test('owner project help opens a script-free sandbox; external links need server authorization', async () => {
  const fetcher = vi.fn().mockImplementation(async () => Response.json(doc()));
  vi.stubGlobal('fetch', fetcher);
  const view = render(
    <RuntimeMenuHelp
      menu={{ name: 'Menu', url: '<CURRENT>\\help\\guide.html', projectId: 'one' }}
      runtime
    />,
  );
  fireEvent.click(await view.findByRole('link'));
  const frame = await waitFor(() => {
    const iframe = view.getByTitle('隔離されたヘルプ文書');
    expect(iframe.getAttribute('srcdoc')).toContain('Guide');
    return iframe;
  });
  expect(frame.getAttribute('sandbox')).toBe('');
  expect(frame.hasAttribute('src')).toBe(false);
  expect(
    fetcher.mock.calls.every(([url]) =>
      String(url).includes('/execute/presentation/help/document?menu=&reference='),
    ),
  ).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(2); // reauthorize on activation, not just preload
  fetcher.mockImplementation(async () =>
    Response.json({ kind: 'external', url: 'https://example.org/help' }),
  );
  view.rerender(
    <RuntimeMenuHelp menu={{ name: 'Web', url: 'https://example.org/help', projectId: 'one' }} />,
  );
  expect((await view.findByRole('link')).getAttribute('href')).toBe('#help');
});

test('opaque fragment navigation is applied after document load without guest DOM access', async () => {
  const revoked = vi.fn();
  const url = 'blob:' + location.origin + '/controlled-help';
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL() {
        return url;
      }
      static revokeObjectURL(value: string) {
        revoked(value);
      }
    },
  );
  const fetcher = vi.fn(async () =>
    Response.json({ ...doc('<h1 id="part">Guide</h1>'), fragment: 'part' }),
  );
  vi.stubGlobal('fetch', fetcher);
  const view = render(
    <RuntimeMenuHelp menu={{ name: 'Guide', url: 'guide.html#part', projectId: 'one' }} />,
  );
  fireEvent.click(await view.findByRole('link'));
  const frame = await view.findByTitle('隔離されたヘルプ文書');
  expect(frame.getAttribute('src')).toBe(url);
  expect(frame.getAttribute('sandbox')).toBe('');
  fireEvent.load(frame);
  expect(frame.getAttribute('src')).toBe(url + '#help-anchor-part');
  view.unmount();
  expect(revoked).toHaveBeenCalledWith(url);
});

function popup() {
  const value = { opener: {}, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
  vi.spyOn(window, 'open').mockReturnValue(value as unknown as Window);
  return value;
}

test('root external activation rechecks after preflight and closes its blank window on denial', async () => {
  const child = popup();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ kind: 'external', url: 'https://example.org/help' }));
  vi.stubGlobal('fetch', fetcher);
  const view = render(
    <RuntimeMenuHelp
      menu={{ name: 'Web', url: 'https://example.org/help', projectId: 'one' }}
      runtime
    />,
  );
  const link = await view.findByRole('link');
  expect(link.getAttribute('href')).toBe('#help');
  expect(link.hasAttribute('target')).toBe(false);
  fetcher.mockResolvedValueOnce(Response.json({ error: 'destination revoked' }, { status: 422 }));
  fireEvent.click(link);
  await waitFor(() => expect(view.getByRole('alert').textContent).toContain('destination revoked'));
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(child.location.replace).not.toHaveBeenCalled();
  expect(child.opener).toBeNull();
  expect(child.close).toHaveBeenCalled();
});

test('allowed root external activation uses only the newly checked URL and has no opener', async () => {
  const child = popup();
  const fetcher = vi.fn(async () =>
    Response.json({ kind: 'external', url: 'https://example.org/help' }),
  );
  vi.stubGlobal('fetch', fetcher);
  const view = render(
    <RuntimeMenuHelp menu={{ name: 'Web', url: 'https://example.org/help', projectId: 'one' }} />,
  );
  fireEvent.click(await view.findByRole('link'));
  await view.findByText('外部ヘルプを開きました。');
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(child.location.replace).toHaveBeenCalledExactlyOnceWith('https://example.org/help');
  expect(child.opener).toBeNull();
  expect(child.close).not.toHaveBeenCalled();
});

test('external viewer launch retains the source document cursor and rechecks at actual use', async () => {
  const child = popup();
  const source = doc('<a href="https://example.org/manual">External manual</a>');
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(source))
    .mockResolvedValueOnce(Response.json(source));
  vi.stubGlobal('fetch', fetcher);
  const view = render(
    <RuntimeMenuHelp menu={{ name: 'Manual', url: 'docs/help.html', projectId: 'one' }} />,
  );
  fireEvent.click(await view.findByRole('link'));
  fetcher.mockResolvedValueOnce(
    Response.json({ kind: 'external', url: 'https://example.org/manual' }),
  );
  fireEvent.click(await view.findByRole('button', { name: 'External manual' }));
  const launch = await view.findByRole('button', { name: '外部ヘルプを開く' });
  expect(window.open).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(Response.json({ error: 'destination revoked' }, { status: 422 }));
  fireEvent.click(launch);
  await view.findByText('destination revoked');
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(fetcher.mock.calls[3]![0]).toBe(fetcher.mock.calls[2]![0]);
  expect(String(fetcher.mock.calls[3]![0])).toContain(
    '&token=cursor&link=https%3A%2F%2Fexample.org%2Fmanual',
  );
  expect(child.location.replace).not.toHaveBeenCalled();
  expect(child.close).toHaveBeenCalled();
});

test('closing a held external launch retires its window and cannot navigate on a late body', async () => {
  const child = popup();
  let release!: (response: Response) => void;
  const remote = { kind: 'external', url: 'https://example.org/help' };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(remote))
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
  vi.stubGlobal('fetch', fetcher);
  const view = render(
    <RuntimeMenuHelp menu={{ name: 'Web', url: remote.url, projectId: 'one' }} />,
  );
  const link = await view.findByRole('link');
  fireEvent.click(link);
  fireEvent.click(link);
  expect(window.open).toHaveBeenCalledOnce();
  const signal = fetcher.mock.calls[1]![1].signal;
  fireEvent.click(view.getByRole('button', { name: 'ヘルプを閉じる' }));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    release(Response.json(remote));
  });
  expect(child.close).toHaveBeenCalled();
  expect(child.location.replace).not.toHaveBeenCalled();
  expect(view.queryByRole('dialog')).toBeNull();
});

test('late resolution/body cannot authorize a replacement project and missing/unsafe help stays visible', async () => {
  let release!: (response: Response) => void;
  const fetcher = vi.fn().mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  vi.stubGlobal('fetch', fetcher);
  const view = render(
    <RuntimeMenuHelp menu={{ name: 'Old', url: 'guide.html', projectId: 'one' }} runtime />,
  );
  fetcher.mockImplementation(async () =>
    Response.json({ error: 'missing guide' }, { status: 422 }),
  );
  view.rerender(
    <RuntimeMenuHelp menu={{ name: 'New', url: 'guide.html', projectId: 'two' }} runtime />,
  );
  release(Response.json(doc()));
  await waitFor(() => expect(view.getByRole('alert').textContent).toContain('missing guide'));
  expect(view.queryByRole('link')).toBeNull();
  expect(fetcher.mock.calls[0]![1].signal.aborted).toBe(true);
});

test('HTML subset strips active markup, all attributes, resources and navigation, retaining text and explicit link targets', () => {
  const value = passiveHelpHtml(
    `<base href="https://evil.test"><meta http-equiv="refresh" content="0;url=https://evil.test"><h1 onclick="evil()">Guide</h1><script>parent.evil()</script><iframe src="https://evil.test"></iframe><form action="https://evil.test"><input autofocus></form><svg><a href="javascript:evil()">bad</a></svg><style>body{background:url(https://evil.test)}</style><p style="color:red"><a href="../next.html#part" target="_top">Next</a><img src="https://evil.test" onerror="evil()" alt="diagram"></p>`,
  );
  expect(value.links).toEqual([{ label: 'Next', href: '../next.html#part' }]);
  expect(value.html).toContain('Guide');
  expect(value.html).toContain('Next [1]');
  expect(value.html).toContain('diagram');
  expect(value.html).not.toMatch(
    /evil|onclick|onerror|<script|<iframe|<form|<svg|<base|http-equiv="refresh"|href=/i,
  );
  expect(value.html).toContain("default-src 'none'");
});
