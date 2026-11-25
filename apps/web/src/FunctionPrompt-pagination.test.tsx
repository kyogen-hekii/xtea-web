// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { newDocument, newField, newFunction, newTable, type AppPage } from '@xtea/model';
import { FunctionPrompt } from './FunctionPrompt';
import { FunctionRunner } from './ApplicationRunner';

beforeAll(() =>
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value() {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value() {
        this.open = false;
      },
    },
  }),
);
afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});
afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event('pagehide'));
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test.each([false, true])(
  'a held typed close removes the former rows (multiple=%s)',
  async (multiple) => {
    vi.useFakeTimers();
    const document = newDocument('runtime', 'Closed', 'Closed');
    const table = newTable('Rows', 'Rows');
    table.fields = [{ ...newField('ID', 'ID'), nullable: false }];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    const fn = newFunction('List', table, 'XF100');
    if (multiple) fn.buttons.push({ action: 'RETURN_ROWS', caption: 'Return checked' });
    document.tables = [table];
    document.functions = [fn];
    vi.stubGlobal('navigator', {
      locks: { request: vi.fn(async (_name, _options, callback) => callback({})) },
    });
    let deliver!: (value: Response) => void;
    const held = new Promise<Response>((resolve) => {
      deliver = resolve;
    });
    vi.stubGlobal('confirm', () => true);
    const read = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      return url.pathname.endsWith('/records') ? held : Response.json({});
    });
    vi.stubGlobal('fetch', read);
    const selected = vi.fn();
    const view = render(
      <FunctionPrompt
        id="project"
        document={document}
        fn={fn}
        table={table}
        parameters={{}}
        initialPage={{
          records: [{ key: { ID: 'old row' }, revision: 'r', values: { 'Rows.ID': 'old row' } }],
          total: 2,
          offset: 0,
          limit: 1,
          hasMore: true,
          readCount: 1,
        }}
        onSelectRows={selected}
        onClose={() => {}}
        onReturn={selected}
      />,
    );
    expect(view.getByRole('cell', { name: 'old row' })).toBeDefined();
    const choose = (
      multiple
        ? view.getByRole('checkbox', { name: '行を選択 old row' })
        : view.getByRole('button', { name: 'この行を選択' })
    ) as HTMLInputElement | HTMLButtonElement;
    if (multiple) {
      fireEvent.click(choose);
      expect((choose as HTMLInputElement).checked).toBe(true);
    }
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: '続きを読む' }));
    });
    expect((view.getByRole('button', { name: '続きを読む' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(choose.disabled).toBe(true);
    const action = multiple
      ? (view.getByRole('button', { name: 'Return checked' }) as HTMLButtonElement)
      : choose;
    expect(action.disabled).toBe(true);
    fireEvent.click(action);
    fireEvent.click(view.getByRole('button', { name: '続きを読む' }));
    expect(read.mock.calls.filter(([input]) => String(input).includes('more=true'))).toHaveLength(
      1,
    );
    expect(selected).not.toHaveBeenCalled();
    await act(async () => {
      deliver(Response.json({ kind: 'closed', error: 'List closed' }, { status: 409 }));
    });
    expect(view.getByText('List closed')).toBeDefined();
    expect(view.queryByRole('cell', { name: 'old row' })).toBeNull();
    expect(view.queryByText('データがありません。')).toBeNull();
    expect(selected).not.toHaveBeenCalled();
  },
);

test('standalone continuation blocks row actions and ignores a close after a newer search', async () => {
  vi.useFakeTimers();
  const document = newDocument('runtime', 'Blocks', 'Blocks');
  const table = newTable('Rows', 'Rows');
  table.fields = [{ ...newField('ID', 'ID'), nullable: false }];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const fn = newFunction('List', table, 'XF100');
  fn.attributes.InitialListing = 'T';
  const edit = newFunction('Edit', table, 'XF200');
  document.tables = [table];
  document.functions = [fn, edit];
  vi.stubGlobal('navigator', {
    locks: { request: vi.fn(async (_name, _options, callback) => callback({})) },
  });
  vi.stubGlobal('confirm', () => true);
  let deliver!: (value: Response) => void;
  const held = new Promise<Response>((resolve) => {
    deliver = resolve;
  });
  let pages = 0;
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    if (!url.pathname.endsWith('/records')) return Response.json({});
    const more = url.searchParams.get('more') === 'true';
    if (more && pages === 1) return held;
    const value = more ? 'next block' : ++pages === 1 ? 'old row' : 'new row';
    return Response.json({
      records: [{ key: { ID: value }, revision: 'r', values: { 'Rows.ID': value } }],
      total: 2,
      offset: more ? 1 : 0,
      limit: 1,
      hasMore: !more,
      readCount: more ? 2 : 1,
    });
  });
  vi.stubGlobal('fetch', fetch);
  const view = render(
    <FunctionRunner
      id="project"
      document={document}
      fn={fn}
      definitionRevision={1}
      onNavigate={() => {}}
    />,
  );
  await act(async () => vi.advanceTimersByTime(180));
  expect(view.getByRole('cell', { name: 'old row' })).toBeDefined();
  await act(async () => {
    fireEvent.click(view.getByRole('button', { name: '続きを読む' }));
  });
  expect((view.getByRole('button', { name: '続きを読む' }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect((view.getByRole('button', { name: '編集' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(view.getByRole('button', { name: '再読み込み' }));
  await act(async () => vi.advanceTimersByTime(180));
  expect(view.getByRole('cell', { name: 'new row' })).toBeDefined();
  await act(async () => {
    fireEvent.click(view.getByRole('button', { name: '続きを読む' }));
  });
  expect(view.getByRole('cell', { name: 'next block' })).toBeDefined();
  await act(async () => {
    deliver(Response.json({ kind: 'closed', error: 'Old list closed' }, { status: 409 }));
  });
  expect(view.getByRole('cell', { name: 'next block' })).toBeDefined();
  expect(view.queryByText('Old list closed')).toBeNull();
  expect(
    view
      .getAllByRole('button', { name: '編集' })
      .every((button) => !(button as HTMLButtonElement).disabled),
  ).toBe(true);
});

test('non-retained prompt transport uses retained HTTP pages without concatenating or losing read-all', async () => {
  vi.useFakeTimers();
  const document = newDocument('runtime', 'Paged', 'Paged'),
    table = newTable('Rows', 'Rows');
  table.fields = [{ ...newField('ID', 'ID'), nullable: false }];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const fn = newFunction('List', table, 'XF100');
  document.tables = [table];
  document.functions = [fn];
  let extended = false,
    complete = false;
  const page = (offset = 0): AppPage => ({
    records: [
      {
        key: { ID: offset ? '76' : '1' },
        revision: 'r',
        values: { 'Rows.ID': offset ? '76' : '1' },
      },
    ],
    total: complete ? 231 : 346,
    offset,
    limit: 50,
    pagedRead: true,
    hasMore: !complete,
    loadedCount: complete ? 231 : extended ? 100 : 50,
    readCount: complete ? 346 : extended ? 149 : 74,
  });
  const requests: URL[] = [];
  vi.stubGlobal('navigator', {
    locks: { request: vi.fn(async (_name, _options, callback) => callback({})) },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (!url.pathname.endsWith('/records')) return Response.json({});
      requests.push(url);
      if (url.searchParams.get('readAll') === 'true') {
        complete = true;
        return Response.json(page());
      }
      if (url.searchParams.get('more') === 'true') {
        extended = true;
        return Response.json(page(50));
      }
      return Response.json(page(Number(url.searchParams.get('offset') ?? 0)));
    }),
  );
  const view = render(
    <FunctionPrompt
      id="project"
      document={document}
      fn={fn}
      table={table}
      parameters={{}}
      initialPage={page()}
      onClose={() => {}}
      onReturn={() => {}}
    />,
  );
  await act(async () => {});
  const notice = view.getByText(/読込済み 50件/);
  expect(notice.tagName).toBe('P');
  expect(notice.id).toBeTruthy();
  expect(notice.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
  expect(view.getByRole('table', { description: /読込済み 50件（走査 74行）/ })).toBeDefined();
  await act(async () => {
    fireEvent.click(view.getByRole('button', { name: '続きを読む' }));
  });
  await act(async () => vi.advanceTimersByTime(180));
  expect(view.getByRole('cell', { name: '76' })).toBeDefined();
  expect(view.getAllByRole('row')).toHaveLength(2); // header + incoming page, not outgoing+incoming
  await act(async () => {
    fireEvent.click(view.getByRole('button', { name: '全件を読む' }));
  });
  await act(async () => vi.advanceTimersByTime(180));
  expect(view.getByRole('cell', { name: '1' })).toBeDefined();
  expect(view.queryByRole('button', { name: '全件を読む' })).toBeNull();
  const completeNotice = view.getByText(/読込済み 231件/);
  expect(completeNotice.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
  expect(completeNotice.id).toBe(notice.id);
  expect(view.getByRole('table', { description: /読込済み 231件.*読取完了/ })).toBeDefined();
  const continuation = requests.find((url) => url.searchParams.get('more') === 'true')!;
  const all = requests.find((url) => url.searchParams.get('readAll') === 'true')!;
  expect(continuation.searchParams.get('offset')).toBe('74');
  expect(all.searchParams.get('offset')).toBe('149');
  expect(all.searchParams.get('refresh')).toBe(continuation.searchParams.get('refresh'));

  const other = render(
    <FunctionPrompt
      id="other-project"
      document={document}
      fn={fn}
      table={table}
      parameters={{}}
      initialPage={page()}
      onClose={() => {}}
      onReturn={() => {}}
    />,
  );
  await act(async () => {});
  const otherNotice = within(other.container).getByText(/読込済み 231件/);
  expect(otherNotice.id).toBeTruthy();
  expect(otherNotice.id).not.toBe(notice.id);
  expect(
    within(other.container).getByRole('table', { description: /読込済み 231件.*読取完了/ }),
  ).toBeDefined();
});
