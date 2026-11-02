// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { RuntimeMenuHelp, type RuntimeHelpMenu } from './RuntimeMenuHelp';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { runtimeFetch } from './runtime-fetch';
vi.mock('./components', () => ({
  Modal: ({ children }: { children: React.ReactNode }) => <div role="dialog">{children}</div>,
}));
vi.mock('./runtime-fetch', async (original) => ({
  ...(await original<typeof import('./runtime-fetch')>()),
  runtimeFetch: vi.fn(),
}));
const fetcher = vi.mocked(runtimeFetch);
const menu: RuntimeHelpMenu = {
  name: 'Allowed',
  menuId: 'MAIN',
  projectId: 'one',
  help: { kind: 'project' },
};
const doc = (html = '<h1>Scoped guide</h1>') => ({
  kind: 'document',
  token: 'cursor',
  name: 'guide.html',
  mime: 'text/html',
  base64: btoa(html),
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});
const control = (current?: RuntimeHelpMenu, scoped?: typeof fetch) => (
  <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', fetch: scoped }}>
    <RuntimeMenuHelp menu={current} runtime />
  </RuntimeRenderScopeContext.Provider>
);

test('runtime help uses only the granted-menu selector; navigation carries the opaque document cursor', async () => {
  fetcher.mockImplementation(async () =>
    Response.json(doc('<a href="chapter/next.html">Next chapter</a>')),
  );
  const view = render(control(menu));
  const link = await view.findByRole('link', { name: /F1 Allowed/ });
  expect(link.hasAttribute('data-runtime-help')).toBe(true);
  fireEvent.click(link);
  fireEvent.click(await view.findByRole('button', { name: 'Next chapter' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  expect(String(fetcher.mock.calls[2]![0])).toBe(
    '/api/projects/one/execute/presentation/help/document?menu=MAIN&token=cursor&link=chapter%2Fnext.html',
  );
  expect(
    fetcher.mock.calls.every(
      ([url]) => !String(url).includes('/assets') && !String(url).includes('reference='),
    ),
  ).toBe(true);
});

test('runtime help resolves and activates through the originating bound transport', async () => {
  const scoped = vi.fn<typeof fetch>(async () => Response.json(doc()));
  const view = render(control(menu, scoped));
  fireEvent.click(await view.findByRole('link'));
  await view.findByTitle('隔離されたヘルプ文書');
  expect(scoped).toHaveBeenCalledTimes(2);
  expect(fetcher).not.toHaveBeenCalled();
});

test('late activation is aborted and cannot publish into a replacement menu/project', async () => {
  let release!: (value: Response) => void;
  fetcher.mockResolvedValueOnce(Response.json(doc()));
  fetcher.mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  const view = render(control(menu));
  fireEvent.click(await view.findByRole('link'));
  const signal = fetcher.mock.calls[1]![1]!.signal!;
  fetcher.mockResolvedValueOnce(Response.json({ error: '利用できません' }, { status: 404 }));
  view.rerender(control({ ...menu, projectId: 'two', menuId: 'OTHER' }));
  release(Response.json(doc()));
  await waitFor(() => expect(view.getByRole('alert').textContent).toContain('利用できません'));
  expect(signal.aborted).toBe(true);
  expect(view.queryByRole('dialog')).toBeNull();
  expect(view.queryByRole('link')).toBeNull();
});

test('replaced bound identity retires held help and a new menu remains operable', async () => {
  let release!: (response: Response) => void;
  const previous = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(doc()));
  previous.mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  const next = vi.fn<typeof fetch>(async () => Response.json(doc('<h1>New identity</h1>')));
  const view = render(control(menu, previous));
  const link = await view.findByRole('link');
  fireEvent.click(link);
  const oldSignal = previous.mock.calls[1]![1]!.signal!;
  view.rerender(control(menu, next));
  expect(view.queryByRole('dialog')).toBeNull();
  expect(oldSignal.aborted).toBe(true);
  release(Response.json(doc('<h1>Old identity</h1>')));
  fireEvent.click(await view.findByRole('link'));
  await waitFor(() =>
    expect(view.getByTitle('隔離されたヘルプ文書').getAttribute('srcdoc')).toContain(
      'New identity',
    ),
  );
  expect(previous).toHaveBeenCalledTimes(2);
  expect(next).toHaveBeenCalledTimes(2);
});

test('a held external launch cannot navigate after bound authentication replacement', async () => {
  const child = { opener: {}, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
  vi.spyOn(window, 'open').mockReturnValue(child as unknown as Window);
  let release!: (response: Response) => void;
  const remote = { kind: 'external', url: 'https://example.org/help' };
  const previous = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(remote))
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
  const next = vi.fn<typeof fetch>(async () => Response.json(doc()));
  const external = { ...menu, help: { kind: 'external' as const, url: remote.url } };
  const view = render(control(external, previous));
  fireEvent.click(await view.findByRole('link'));
  const signal = previous.mock.calls[1]![1]!.signal!;
  view.rerender(control(menu, next));
  expect(signal.aborted).toBe(true);
  expect(child.close).toHaveBeenCalled();
  await act(async () => {
    release(Response.json(remote));
  });
  expect(child.location.replace).not.toHaveBeenCalled();
  expect(view.queryByRole('dialog')).toBeNull();
  fireEvent.click(await view.findByRole('link'));
  await view.findByTitle('隔離されたヘルプ文書');
  expect(window.open).toHaveBeenCalledOnce();
});

test('external help is revalidated by the service; incomplete runtime scope never calls owner assets', async () => {
  fetcher.mockResolvedValueOnce(
    Response.json({ kind: 'external', url: 'https://example.org/help' }),
  );
  const view = render(
    control({ ...menu, help: { kind: 'external', url: 'https://example.org/help' } }),
  );
  expect((await view.findByRole('link')).getAttribute('href')).toBe('#help');
  fetcher.mockResolvedValueOnce(Response.json({ kind: 'external', url: 'javascript:alert(1)' }));
  view.rerender(control({ ...menu, menuId: 'NEXT' }));
  await waitFor(() => expect(view.getByRole('alert')).toBeTruthy());
  expect(view.queryByRole('link')).toBeNull();
  view.rerender(control({ name: 'Incomplete', url: 'owner/private.html', projectId: 'one' }));
  expect(fetcher).toHaveBeenCalledTimes(2);
});
