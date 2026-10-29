// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { newField } from '@xtea/model';
import { RecordInput } from './RecordInput';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { bindRuntimeFetch, runtimeFetch, setRuntimeLifetime } from './runtime-fetch';

vi.mock('./runtime-fetch', async (original) => ({
  ...(await original<typeof import('./runtime-fetch')>()),
  runtimeFetch: vi.fn(),
}));
const fetcher = vi.mocked(runtimeFetch);
const project = 'project-one',
  run = '11111111-1111-4111-8111-111111111111';
const token = 'A'.repeat(43);
const base = `/api/projects/${project}/execute/presentation/images`;
const preview = (p = project, r = run) =>
  `/api/projects/${p}/execute/presentation/images/download?run=${r}&token=${token}`;
const field = { ...newField('PHOTO', '写真'), type: 'CHAR', attributes: { TypeOptions: 'IMAGE' } };
const item = { source: 'T.PHOTO', caption: '写真', visible: true, options: 'ROWS(3)' };
afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event('pagehide'));
  setRuntimeLifetime(undefined);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function setup(
  value: string | null = 'one.png',
  runId: string | null = run,
  disabled = false,
  scoped?: typeof fetch,
) {
  const create = vi.fn((_blob: Blob) => 'blob:scoped');
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  const onChange = vi.fn();
  const control = (nextRun = runId, nextValue = value, locked = disabled) => (
    <RuntimeRenderScopeContext.Provider
      value={{ role: 'runtime', runId: nextRun ?? undefined, fetch: scoped }}
    >
      <RecordInput
        field={field}
        item={item}
        value={nextValue}
        projectId={project}
        imageFolder="ignored"
        props={{ 'aria-label': '写真', disabled: locked }}
        onChange={onChange}
      />
    </RuntimeRenderScopeContext.Provider>
  );
  return { ...render(control()), control, create, revoke, onChange };
}
function normal() {
  fetcher.mockImplementation(async (input) => {
    const path = String(input);
    if (path.includes('/resolve?')) return Response.json({ preview: preview() });
    if (path.includes('/download?'))
      return new Response(new Uint8Array([137, 80, 78, 71]), {
        headers: { 'content-type': 'image/png' },
      });
    return Response.json({
      images: [
        { name: 'one.png', preview: preview() },
        { name: 'two.png', preview: preview() },
      ],
    });
  });
}

test('a delayed IMAGE resolution cannot fetch a preview or create an object URL after logout', async () => {
  vi.stubGlobal('navigator', {
    locks: { request: vi.fn(async (_name, _options, callback) => callback({})) },
  });
  let release!: (response: Response) => void;
  let entered!: () => void;
  const seen = new Promise<void>((resolve) => (entered = resolve));
  const network = vi.fn<typeof fetch>(async (input) => {
    if (String(input).includes('/resolve?')) {
      entered();
      return new Promise<Response>((resolve) => (release = resolve));
    }
    return Response.json({ images: [{ name: 'one.png', preview: preview() }] });
  });
  vi.stubGlobal('fetch', network);
  setRuntimeLifetime('A'.repeat(22));
  const view = setup('one.png', run, false, bindRuntimeFetch('A'.repeat(22)));
  await seen;
  setRuntimeLifetime(undefined);
  setRuntimeLifetime('B'.repeat(22));
  await act(async () => release(Response.json({ preview: preview() })));
  await act(async () => await new Promise<void>((resolve) => setTimeout(resolve, 0)));
  expect(network).toHaveBeenCalledTimes(2);
  expect(network.mock.calls.some(([input]) => String(input).includes('/download?'))).toBe(false);
  expect(view.create).not.toHaveBeenCalled();
  expect(view.queryByRole('img')).toBeNull();
});

test('runtime IMAGE only calls frame-scoped inventory, resolution and preview; selection keeps scalar value', async () => {
  normal();
  const view = setup();
  await view.findByRole('img', { name: '写真のプレビュー' });
  const urls = fetcher.mock.calls.map(([url]) => String(url));
  expect(urls).toEqual([
    `${base}?run=${run}`,
    `${base}/resolve?run=${run}&reference=one.png`,
    preview(),
  ]);
  expect(urls.every((url) => !url.includes('/assets'))).toBe(true);
  expect(view.create.mock.calls[0]![0]).toMatchObject({ type: 'image/png' });
  fireEvent.click(view.getByRole('button', { name: '写真の画像を選択' }));
  fireEvent.change(view.getByRole('combobox'), { target: { value: 'two.png' } });
  fireEvent.click(view.getByRole('button', { name: '画像選択を確定' }));
  expect(view.onChange).toHaveBeenCalledExactlyOnceWith('two.png');
  view.unmount();
  expect(view.revoke).toHaveBeenCalledWith('blob:scoped');
});

test('missing runtime frame fails closed without any owner inventory or data request', async () => {
  const view = setup('one.png', null);
  await waitFor(() => expect(view.getByRole('status').textContent).toContain('現在の実行画面'));
  expect(fetcher).not.toHaveBeenCalled();
  expect(
    (view.getByRole('button', { name: '写真の画像を選択' }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

for (const unsafe of [
  'https://other.example/attack',
  preview('different-project'),
  preview(project, '22222222-2222-4222-8222-222222222222'),
  preview() + '&extra=1',
  `/api/projects/${project}/assets/download?path=secret`,
])
  test(`a foreign, stale or unsafe preview is never fetched: ${unsafe}`, async () => {
    fetcher.mockResolvedValue(Response.json({ images: [{ name: 'bad.png', preview: unsafe }] }));
    const view = setup();
    await waitFor(() => expect(view.getByRole('status').textContent).toContain('参照を確認'));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(view.queryByRole('img')).toBeNull();
    expect(view.onChange).not.toHaveBeenCalled();
  });

test('a changed frame clears the old preview; protected controls cannot select, and active MIME is not rendered', async () => {
  normal();
  const view = setup();
  await view.findByRole('img');
  fireEvent.click(view.getByRole('button', { name: '写真の画像を選択' }));
  fireEvent.change(view.getByRole('combobox'), { target: { value: 'two.png' } });
  view.rerender(view.control(run, 'one.png', true));
  fireEvent.click(view.getByRole('button', { name: '画像選択を確定' }));
  expect(view.onChange).not.toHaveBeenCalled();
  fetcher.mockImplementation(async (input) =>
    String(input).includes('/resolve?')
      ? Response.json({ preview: preview(project, '22222222-2222-4222-8222-222222222222') })
      : String(input).includes('/download?')
        ? new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } })
        : Response.json({
            images: [
              {
                name: 'one.png',
                preview: preview(project, '22222222-2222-4222-8222-222222222222'),
              },
            ],
          }),
  );
  view.rerender(view.control('22222222-2222-4222-8222-222222222222', 'one.png', true));
  await waitFor(() => expect(view.getByRole('status').textContent).toContain('プレビュー対応画像'));
  expect(view.revoke).toHaveBeenCalledWith('blob:scoped');
  expect(view.queryByRole('img')).toBeNull();
});
