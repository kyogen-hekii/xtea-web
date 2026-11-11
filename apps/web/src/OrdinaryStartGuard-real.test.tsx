// @vitest-environment jsdom
import { act, cleanup, configure, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { ApplicationRunner } from './ApplicationRunner';
import { runtimeFetch } from './runtime-fetch';

// Real runtime work (QuickJS, SQLite) can exceed testing-library's 1 s wait under suite load.
configure({ asyncUtilTimeout: 15_000 });

vi.mock('./runtime-fetch', () => ({
  runtimeFetch: vi.fn(),
  lostRuntime: vi.fn().mockResolvedValue(false),
}));
const fetcher = vi.mocked(runtimeFetch);
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test.each(['XF300', 'XF310'] as const)(
  'owner %s reselect can start again while the prior response remains pending',
  async (type) => {
    const document = headerDetailFixture('OwnerReselect' + type).documents[0]!;
    const fn = document.functions.find((item) => item.type === type)!;
    document.functions = [fn, ...document.functions.filter((item) => item.id !== fn.id)];
    let starts = 0;
    let lose!: (error: Error) => void;
    fetcher.mockImplementation(async (input) => {
      const path = input instanceof Request ? input.url : String(input);
      if (path.endsWith('/application'))
        return Response.json({ activeRevision: 1, activeDocument: document.id });
      if (path.endsWith('/execute'))
        return Response.json({
          document,
          revision: 1,
          session: { id: 'session', startedAt: '' },
          preload: { skipped: false, requested: [], prepared: [], diagnostics: [] },
        });
      if (path.endsWith('/start')) {
        starts++;
        if (starts === 1) return new Promise<Response>((_, reject) => (lose = reject));
        return Response.json({ error: 'prior run conflict' }, { status: 409 });
      }
      if (path.includes('/records'))
        return Response.json({ records: [], total: 0, offset: 0, limit: 50 });
      return Response.json({});
    });
    const view = render(<ApplicationRunner id="project" activeRevision={1} />);
    fireEvent.change(await view.findByLabelText('見出しキー TENANT'), {
      target: { value: '2026' },
    });
    fireEvent.change(view.getByLabelText('見出しキー CODE'), { target: { value: 'A' } });
    fireEvent.click(view.getByRole('button', { name: '見出しを開く' }));
    await waitFor(() => expect(starts).toBe(1));
    const menu = view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement;
    expect(menu.disabled).toBe(false);
    fireEvent.click(view.getByRole('button', { name: '見出しを選び直す' }));
    fireEvent.click(view.getByRole('button', { name: '見出しを開く' }));
    await view.findByText('prior run conflict');
    expect(starts).toBe(2); // This is main's pre-existing owner double-start gap.
    expect(menu.disabled).toBe(false);
    expect(view.queryByRole('button', { name: '保存状況を確認して新規実行を許可' })).toBeNull();
    await act(async () => lose(Error('first response lost')));
    expect(menu.disabled).toBe(false);
    expect(view.queryByRole('button', { name: '保存状況を確認して新規実行を許可' })).toBeNull();
    expect((view.getByRole('button', { name: '処理を開始' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  },
);
