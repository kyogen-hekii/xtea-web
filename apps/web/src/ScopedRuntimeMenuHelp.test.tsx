// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { RuntimeMenuHelp, type RuntimeHelpMenu } from './RuntimeMenuHelp';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { runtimeFetch } from './runtime-fetch';
import { downloadRuntimeFile } from './runtime-download';

vi.mock('./runtime-fetch', async (original) => ({
  ...(await original<typeof import('./runtime-fetch')>()),
  runtimeFetch: vi.fn(),
}));
vi.mock('./runtime-download', () => ({ downloadRuntimeFile: vi.fn() }));
const fetcher = vi.mocked(runtimeFetch),
  download = vi.mocked(downloadRuntimeFile);
const menu: RuntimeHelpMenu = {
  name: 'Allowed',
  menuId: 'MAIN',
  projectId: 'one',
  help: { kind: 'project' },
};
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const control = (current?: RuntimeHelpMenu, scoped?: typeof fetch) => (
  <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', fetch: scoped }}>
    <RuntimeMenuHelp menu={current} runtime />
  </RuntimeRenderScopeContext.Provider>
);

test('runtime project help resolves only by granted menu ID and uses the scoped inert download', async () => {
  fetcher.mockResolvedValue(Response.json({ status: 'available' }));
  download.mockResolvedValue('');
  const view = render(control(menu));
  const link = await view.findByRole('link', { name: /F1 Allowed/ });
  expect(fetcher.mock.calls.map(([input]) => String(input))).toEqual([
    '/api/projects/one/execute/presentation/help?menu=MAIN',
  ]);
  expect(link.getAttribute('href')).toBe(
    '/api/projects/one/execute/presentation/help/download?menu=MAIN',
  );
  expect(link.hasAttribute('download')).toBe(true);
  expect(link.hasAttribute('data-runtime-help')).toBe(true);
  fireEvent.click(link);
  expect(download).toHaveBeenCalledOnce();
  expect(download.mock.calls[0]![0]).toBe(
    '/api/projects/one/execute/presentation/help/download?menu=MAIN',
  );
  expect(String(download.mock.calls[0]![0])).not.toContain('/assets');
});

test('runtime help resolves and downloads through its originating bound transport', async () => {
  const scoped = vi.fn<typeof fetch>(async () => Response.json({ status: 'available' }));
  download.mockResolvedValue('');
  const view = render(control(menu, scoped));
  fireEvent.click(await view.findByRole('link'));
  expect(scoped).toHaveBeenCalledOnce();
  expect(fetcher).not.toHaveBeenCalled();
  expect(download.mock.calls[0]![3]).toBe(scoped);
});

test('late/denied help cannot authorize a different menu or project and aborts an old download', async () => {
  fetcher.mockResolvedValueOnce(Response.json({ status: 'available' }));
  download.mockImplementationOnce(() => new Promise(() => {}));
  const view = render(control(menu));
  fireEvent.click(await view.findByRole('link'));
  const oldSignal = download.mock.calls[0]![2]!;
  fetcher.mockResolvedValueOnce(Response.json({ status: 'blocked' }));
  view.rerender(control({ ...menu, projectId: 'two', menuId: 'OTHER' }));
  await waitFor(() => expect(view.getByRole('alert').textContent).toContain('利用できません'));
  expect(oldSignal.aborted).toBe(true);
  expect(view.queryByRole('link')).toBeNull();
  expect(fetcher.mock.calls.map(([input]) => String(input))).toEqual([
    '/api/projects/one/execute/presentation/help?menu=MAIN',
    '/api/projects/two/execute/presentation/help?menu=OTHER',
  ]);
});

test('external help requires an exact safe URL revalidated by the service; missing runtime data never calls owner assets', async () => {
  const external: RuntimeHelpMenu = {
    name: 'Web',
    projectId: 'one',
    menuId: 'WEB',
    help: { kind: 'external', url: 'https://example.org/help' },
  };
  fetcher.mockResolvedValueOnce(
    Response.json({ status: 'external', url: 'https://example.org/help' }),
  );
  const view = render(control(external));
  expect((await view.findByRole('link')).getAttribute('href')).toBe('https://example.org/help');
  fetcher.mockResolvedValueOnce(
    Response.json({ status: 'external', url: 'https://other.example/steal' }),
  );
  view.rerender(control({ ...external, menuId: 'NEXT' }));
  await waitFor(() => expect(view.getByRole('alert')).toBeTruthy());
  expect(view.queryByRole('link')).toBeNull();
  view.rerender(control({ name: 'Incomplete', url: 'owner/secret.html', projectId: 'one' }));
  expect(view.queryByRole('link')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls.every(([input]) => !String(input).includes('/assets'))).toBe(true);
});
