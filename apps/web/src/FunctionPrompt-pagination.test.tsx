// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { newDocument, newField, newFunction, newTable, type AppPage } from '@xtea/model';
import { FunctionPrompt } from './FunctionPrompt';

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
