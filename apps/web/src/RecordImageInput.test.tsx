// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { newField } from '@xtea/model';
import { RecordInput } from './RecordInput';

const field = {
  ...newField('PHOTO', '写真'),
  type: 'CHAR',
  size: 200,
  attributes: { TypeOptions: 'IMAGE' },
};
const item = {
  source: 'Any.PHOTO',
  caption: '写真',
  visible: true,
  options: 'WIDTH(400),ROWS(11)',
};
const assets = [
  { path: 'images/first.png', kind: 'image', mime: 'image/png' },
  { path: 'images/second.png', kind: 'image', mime: 'image/png' },
  { path: 'outside.png', kind: 'image', mime: 'image/png' },
  { path: 'images/active.svg', kind: 'attachment', mime: 'image/svg+xml' },
];
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function setup(
  value: string | null = 'first.png',
  disabled = false,
  scope = { assets, folder: '<CURRENT>\\images' },
) {
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    return url.includes('/download?')
      ? new Response(new Uint8Array([137, 80, 78, 71]))
      : Response.json({ assets: scope.assets, revision: 1 });
  });
  vi.stubGlobal('fetch', fetcher);
  const create = vi.fn((_blob: Blob) => 'blob:raster');
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  const onChange = vi.fn();
  const control = (value: string | null, disabled = false, projectId = 'one') => (
    <RecordInput
      field={field}
      item={item}
      value={value}
      projectId={projectId}
      imageFolder={scope.folder}
      props={{ 'aria-label': '写真', disabled }}
      onChange={onChange}
    />
  );
  return { ...render(control(value, disabled)), onChange, fetcher, create, revoke, control };
}

test('IMAGE uses scoped raster bytes, retains scalar filenames and cancels selection without changing the draft', async () => {
  const view = setup();
  await view.findByRole('img', { name: '写真のプレビュー' });
  expect(view.fetcher.mock.calls.map(([url]) => String(url))).toEqual([
    '/api/projects/one/assets',
    '/api/projects/one/assets/download?path=images%2Ffirst.png',
  ]);
  expect(view.create.mock.calls[0]![0]).toMatchObject({ type: 'image/png' });
  expect(view.onChange).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: '写真の画像を選択' }));
  expect(
    Array.from(view.getByRole('combobox').querySelectorAll('option')).map((option) => option.value),
  ).toEqual(['', 'first.png', 'second.png']);
  fireEvent.change(view.getByRole('combobox'), { target: { value: 'second.png' } });
  fireEvent.click(view.getByRole('button', { name: '画像選択を取消' }));
  expect(view.onChange).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: '写真の画像を選択' }));
  fireEvent.change(view.getByRole('combobox'), { target: { value: 'second.png' } });
  fireEvent.click(view.getByRole('button', { name: '画像選択を確定' }));
  expect(view.onChange).toHaveBeenCalledExactlyOnceWith('second.png');
  view.rerender(view.control('second.png'));
  await waitFor(() => expect(view.revoke).toHaveBeenCalledWith('blob:raster'));
  fireEvent.change(view.getByRole('textbox'), { target: { value: '' } });
  expect(view.onChange).toHaveBeenLastCalledWith(null);
});

for (const value of [
  '../secret.png',
  'https://example.org/a.png',
  'FIRST.png',
  'missing.png',
  'active.svg',
])
  test(
    'unsafe/missing/ambiguous/active IMAGE remains a scalar with a visible diagnostic: ' + value,
    async () => {
      const view = setup(value);
      await waitFor(() => expect(view.getByRole('status').textContent).not.toContain('読込中'));
      expect(view.queryByRole('img')).toBeNull();
      expect(view.fetcher).toHaveBeenCalledTimes(1);
      expect((view.getByRole('textbox') as HTMLInputElement).value).toBe(value);
      expect(view.onChange).not.toHaveBeenCalled();
      fireEvent.click(view.getByRole('button', { name: '写真の画像を再読込' }));
      await waitFor(() => expect(view.fetcher).toHaveBeenCalledTimes(2));
      expect(view.onChange).not.toHaveBeenCalled();
    },
  );

test('RV-09 legacy folder identities preview and offer selectable filenames without relaxing new uploads', async () => {
  const view = setup('photo.png', false, {
    folder: '<CURRENT>\\aux\\files',
    assets: [
      { path: 'aux/files/photo.png', kind: 'image', mime: 'image/png' },
      { path: 'aux/files/other.png', kind: 'image', mime: 'image/png' },
      { path: 'images/outside.png', kind: 'image', mime: 'image/png' },
    ],
  });
  await view.findByRole('img');
  expect(view.fetcher.mock.calls.map(([url]) => String(url))).toContain(
    '/api/projects/one/assets/download?path=aux%2Ffiles%2Fphoto.png',
  );
  fireEvent.click(view.getByRole('button', { name: '写真の画像を選択' }));
  expect(
    Array.from(view.getByRole('combobox').querySelectorAll('option')).map((option) => option.value),
  ).toEqual(['', 'photo.png', 'other.png']);
  fireEvent.change(view.getByRole('combobox'), { target: { value: 'other.png' } });
  fireEvent.click(view.getByRole('button', { name: '画像選択を取消' }));
  expect(view.onChange).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: '写真の画像を選択' }));
  fireEvent.change(view.getByRole('combobox'), { target: { value: 'other.png' } });
  fireEvent.click(view.getByRole('button', { name: '画像選択を確定' }));
  expect(view.onChange).toHaveBeenCalledExactlyOnceWith('other.png');
});

test.each(['<CURRENT>photo.png', '<CURRENT>/photo.png'])(
  'RV-10 literal CURRENT filename %s is selectable, cancellable and previews the exact stored identity',
  async (filename) => {
    const reference = './' + filename;
    const path = 'images/' + filename;
    const view = setup('first.png', false, {
      folder: 'images',
      assets: [
        assets[0]!,
        { path, kind: 'image', mime: 'image/png' },
        { path: 'photo.png', kind: 'image', mime: 'image/png' },
      ],
    });
    await view.findByRole('img');
    fireEvent.click(view.getByRole('button', { name: '写真の画像を選択' }));
    expect(
      Array.from(view.getByRole('combobox').querySelectorAll('option')).map(
        (option) => option.value,
      ),
    ).toEqual(['', 'first.png', reference]);
    fireEvent.change(view.getByRole('combobox'), { target: { value: reference } });
    fireEvent.click(view.getByRole('button', { name: '画像選択を取消' }));
    expect(view.onChange).not.toHaveBeenCalled();
    expect((view.getByRole('textbox') as HTMLInputElement).value).toBe('first.png');
    fireEvent.click(view.getByRole('button', { name: '写真の画像を選択' }));
    fireEvent.change(view.getByRole('combobox'), { target: { value: reference } });
    fireEvent.click(view.getByRole('button', { name: '画像選択を確定' }));
    expect(view.onChange).toHaveBeenCalledExactlyOnceWith(reference);
    view.rerender(view.control(reference));
    await view.findByRole('img');
    expect((view.getByRole('textbox') as HTMLInputElement).value).toBe(reference);
    expect(view.fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      '/api/projects/one/assets',
      '/api/projects/one/assets/download?path=images%2Ffirst.png',
      '/api/projects/one/assets',
      '/api/projects/one/assets/download?path=' + encodeURIComponent(path),
    ]);
    expect(view.onChange).toHaveBeenCalledTimes(1);
  },
);

test('protected IMAGE still previews; selection cannot bypass a newly disabled rule control; unmount releases object URLs', async () => {
  const view = setup();
  await view.findByRole('img');
  fireEvent.click(view.getByRole('button', { name: '写真の画像を選択' }));
  fireEvent.change(view.getByRole('combobox'), { target: { value: 'second.png' } });
  view.rerender(view.control('first.png', true));
  expect((view.getByRole('textbox') as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(view.getByRole('button', { name: '画像選択を確定' }));
  expect(view.onChange).not.toHaveBeenCalled();
  view.unmount();
  expect(view.revoke).toHaveBeenCalledWith('blob:raster');
});

test('project changes and failed downloads never reuse another project preview; retry and decode diagnostics leave value untouched', async () => {
  const view = setup();
  await view.findByRole('img');
  view.fetcher.mockImplementation(async (url) =>
    String(url).includes('/download?')
      ? Response.json({ error: 'missing' }, { status: 404 })
      : Response.json({ assets, revision: 1 }),
  );
  view.rerender(view.control('first.png', false, 'two'));
  await waitFor(() => expect(view.getByRole('status').textContent).toBe('missing'));
  expect(view.queryByRole('img')).toBeNull();
  expect(view.fetcher.mock.calls.map(([url]) => String(url))).toContain(
    '/api/projects/two/assets/download?path=images%2Ffirst.png',
  );
  view.fetcher.mockImplementation(async (url) =>
    String(url).includes('/download?')
      ? new Response(new Uint8Array([0]))
      : Response.json({ assets, revision: 1 }),
  );
  fireEvent.click(view.getByRole('button', { name: '写真の画像を再読込' }));
  fireEvent.error(await view.findByRole('img'));
  expect(view.getByRole('status').textContent).toContain('デコードできません');
  expect(view.onChange).not.toHaveBeenCalled();
});
