// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { RuntimeMenuHelp } from './RuntimeMenuHelp';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('HTTP(S) menu help is unchanged; relative help uses the project resolver and inert download only', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify({ status: 'resolved', path: 'help/guide.html' })),
    );
  vi.stubGlobal('fetch', fetcher);
  const view = render(
    <RuntimeMenuHelp menu={{ name: 'Menu', url: 'https://example.org/help' }} runtime />,
  );
  expect(view.getByRole('link').getAttribute('href')).toBe('https://example.org/help');
  expect(fetcher).not.toHaveBeenCalled();
  view.rerender(
    <RuntimeMenuHelp
      menu={{ name: 'Menu', url: '<CURRENT>\\help\\guide.html', projectId: 'one' }}
      runtime
    />,
  );
  await waitFor(() => expect(view.getByRole('link').hasAttribute('download')).toBe(true));
  expect(fetcher.mock.calls[0]![0]).toBe(
    '/api/projects/one/assets/resolve?reference=%3CCURRENT%3E%5Chelp%5Cguide.html',
  );
  expect(view.getByRole('link').getAttribute('href')).toBe(
    '/api/projects/one/assets/download?path=help%2Fguide.html',
  );
  expect(view.getByRole('link').hasAttribute('target')).toBe(false);
});

test('a late resolution cannot authorize another project/menu; missing, ambiguous and unsafe references stay diagnostic', async () => {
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
  fetcher.mockResolvedValue(
    new Response(JSON.stringify({ status: 'missing', reason: 'missing guide' })),
  );
  view.rerender(
    <RuntimeMenuHelp menu={{ name: 'New', url: 'guide.html', projectId: 'two' }} runtime />,
  );
  release(new Response(JSON.stringify({ status: 'resolved', path: 'guide.html' })));
  await waitFor(() => expect(view.getByText(/missing guide/)).toBeTruthy());
  expect(view.queryByRole('link')).toBeNull();
  for (const [url, status] of [
    ['../private', 'blocked'],
    ['HELP.html', 'ambiguous'],
    ['javascript:alert(1)', 'blocked'],
  ]) {
    fetcher.mockResolvedValue(new Response(JSON.stringify({ status, reason: status })));
    view.rerender(<RuntimeMenuHelp menu={{ name: 'New', url: url!, projectId: 'two' }} runtime />);
    await waitFor(() => expect(view.getByText(new RegExp(status!))).toBeTruthy());
    expect(view.queryByRole('link')).toBeNull();
  }
});
