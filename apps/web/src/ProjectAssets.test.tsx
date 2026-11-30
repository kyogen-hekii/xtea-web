// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ProjectAssets } from './ProjectAssets';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('file copy-back retains the stored identity, MIME and metadata and uses the offered revision', async () => {
  const asset = {
    path: 'images/node.png',
    name: 'node.png',
    kind: 'image',
    mime: 'image/png',
    metadata: { native: 'retain' },
    size: 4,
    sha256: 'prior',
  };
  const writes: unknown[] = [];
  const fetcher = vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === 'PUT') {
      writes.push(JSON.parse(String(options.body)));
      return writes.length === 1
        ? Response.json({ error: 'stale revision' }, { status: 409 })
        : Response.json({});
    }
    return Response.json({ assets: [asset], revision: 3, diagnostics: [] });
  });
  vi.stubGlobal('fetch', fetcher);
  const view = render(<ProjectAssets id="project" />);
  fireEvent.click(view.getByText('プロジェクトのファイル（画像・フォント・添付）'));
  const start = await view.findByRole('button', { name: '編集済みの内容を戻す' });
  const file = new File(['data'], 'edited-copy.png', { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => new Uint8Array([0, 255]).buffer,
  });
  const choose = () => {
    fireEvent.click(start);
    const group = within(
      view.getByRole('group', { name: '編集済みファイルの反映: images/node.png' }),
    );
    fireEvent.change(group.getByLabelText('編集済みファイル', { exact: true }), {
      target: { files: [file] },
    });
    return group;
  };
  fireEvent.click(choose().getByRole('button', { name: '内容の置換を取消' }));
  expect(writes).toEqual([]);
  const group = choose();
  fireEvent.click(group.getByRole('button', { name: '内容の置換を確定' }));
  await view.findByText('stale revision');
  const { size: _size, sha256: _sha256, ...definition } = asset;
  expect(writes).toEqual([{ revision: 3, asset: { ...definition, base64: 'AP8=' } }]);
  fireEvent.click(group.getByRole('button', { name: '内容の置換を確定' }));
  await waitFor(() =>
    expect(view.queryByLabelText('編集済みファイル', { exact: true })).toBeNull(),
  );
  expect(writes).toHaveLength(2);
});
