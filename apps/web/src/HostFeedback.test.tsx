// @vitest-environment jsdom
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Modal } from './components';
import { HostFeedback, useHostFeedbackSession } from './HostFeedback';
import { authenticationChanged, currentAuthenticationRevision } from './activity';
import { notifyHostFeedback } from './host-feedback-events';
const id = '11111111-1111-4111-8111-111111111111';
const token = '22222222-2222-4222-8222-222222222222';
const fileToken = '33333333-3333-4333-8333-333333333333';
const path = `/api/projects/${id}/execute`;
const message = {
  id: token,
  expires: Date.now() + 600000,
  kind: 'message',
  message: 'Mail failed without throwing.',
};
const file = {
  id: fileToken,
  expires: Date.now() + 600000,
  kind: 'file',
  name: '通知.txt',
  size: 5,
};
function hint(value = '1') {
  notifyHostFeedback(
    new Response('', { headers: { 'X-Xtea-Host-Feedback': value } }),
    path,
    currentAuthenticationRevision(),
  );
}
beforeAll(() => {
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
  });
});
afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});
afterEach(() => {
  cleanup();
  authenticationChanged();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
test('only a scoped pending hint loads feedback; reads do not acknowledge and explicit ack removes exactly one entry', async () => {
  let entries = [message, file];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith('/ack')) {
      expect(init?.method).toBe('POST');
      entries = [file];
      return Response.json({ acknowledged: true });
    }
    return Response.json({ entries });
  });
  const view = render(<HostFeedback id={id} fetcher={fetcher} />);
  expect(fetcher).not.toHaveBeenCalled();
  act(() => hint());
  await view.findByText(message.message);
  expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
  fireEvent.click(view.getAllByRole('button', { name: 'この通知を確認済みにする' })[0]!);
  await waitFor(() => expect(view.queryByText(message.message)).toBeNull());
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  expect(view.getByRole('button', { name: '外部ファイルをダウンロード: 通知.txt' })).toBeTruthy();
});
test('hint filtering excludes feedback and session-end endpoints but not legitimate function names', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ entries: [message] }));
  const view = render(<HostFeedback id={id} fetcher={fetcher} />);
  const response = new Response('', { headers: { 'X-Xtea-Host-Feedback': '1' } });
  act(() => {
    notifyHostFeedback(response, path + '/host-feedback', currentAuthenticationRevision());
    notifyHostFeedback(response, path + '/session', currentAuthenticationRevision());
    notifyHostFeedback(
      response,
      path + `/host-feedback/${token}/download`,
      currentAuthenticationRevision(),
    );
    notifyHostFeedback(response, 'https://foreign.test' + path, currentAuthenticationRevision());
  });
  expect(fetcher).not.toHaveBeenCalled();
  act(() =>
    notifyHostFeedback(response, path + '/host-feedback/records', currentAuthenticationRevision()),
  );
  await view.findByText(message.message);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('pending hint before mount survives StrictMode replay; a cleared session refreshes without replaying scripts', async () => {
  let entries = [message];
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    expect(String(url)).toBe(path + '/host-feedback');
    return Response.json({ entries });
  });
  hint();
  const view = render(
    <StrictMode>
      <HostFeedback id={id} fetcher={fetcher} />
    </StrictMode>,
  );
  await view.findByText(message.message);
  entries = [];
  act(() => hint('0'));
  await waitFor(() =>
    expect(view.queryByRole('region', { name: '外部処理の通知とファイル' })).toBeNull(),
  );
});
test('late feedback body cannot populate a replacement authentication scope', async () => {
  let resolve!: (value: Response) => void;
  const fetcher = vi.fn<typeof fetch>(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const view = render(<HostFeedback id={id} fetcher={fetcher} />);
  act(() => hint());
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  authenticationChanged();
  view.rerender(<HostFeedback id={id} fetcher={fetcher} />);
  await act(async () => {
    resolve(Response.json({ entries: [message] }));
  });
  expect(view.queryByText(message.message)).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
test('logout while a file body is pending prevents object URL creation and download', async () => {
  let release!: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      release = () => {
        controller.enqueue(new TextEncoder().encode('bytes'));
        controller.close();
      };
    },
  });
  const fetcher = vi.fn<typeof fetch>(async (url) =>
    String(url).endsWith('/download')
      ? new Response(body, {
          headers: { 'Content-Disposition': 'attachment; filename="notice.txt"' },
        })
      : Response.json({ entries: [file] }),
  );
  const create = vi.fn(() => 'blob:test');
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const view = render(<HostFeedback id={id} fetcher={fetcher} />);
  act(() => hint());
  fireEvent.click(
    await view.findByRole('button', { name: '外部ファイルをダウンロード: 通知.txt' }),
  );
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/download'))).toBe(true),
  );
  authenticationChanged();
  view.rerender(<HostFeedback id={id} fetcher={fetcher} />);
  await act(async () => release());
  expect(create).not.toHaveBeenCalled();
  expect(click).not.toHaveBeenCalled();
});
test('a delayed old end completion cannot retire a reopened generation or interrupt its held file body', async () => {
  let releaseEnd!: () => void, releaseFile!: () => void;
  const endResponse = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        releaseEnd = () => {
          controller.enqueue(new TextEncoder().encode('{"ended":true}'));
          controller.close();
        };
      },
    }),
  );
  const fileResponse = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        releaseFile = () => {
          controller.enqueue(new TextEncoder().encode('bytes'));
          controller.close();
        };
      },
    }),
    { headers: { 'Content-Disposition': 'attachment; filename="new.txt"' } },
  );
  const readingEnd = vi.spyOn(endResponse, 'json'),
    readingFile = vi.spyOn(fileResponse, 'blob');
  const fetcher = vi.fn<typeof fetch>(async (input) =>
    String(input).endsWith('/download') ? fileResponse : Response.json({ entries: [file] }),
  );
  const create = vi.fn(() => 'blob:test');
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  let current!: {
    end: (response: Response) => Promise<boolean>;
    signal: AbortSignal;
    generation: number;
  };
  function Session() {
    const session = useHostFeedbackSession(id, fetcher);
    const [ended, setEnded] = useState(false);
    current = {
      ...session,
      end: async (response) => {
        const result = await response.json();
        if (result.ended !== true || !session.retire()) return false;
        setEnded(true);
        return true;
      },
    };
    return (
      <>
        <HostFeedback id={id} fetcher={fetcher} session={session} />
        {ended ? <button onClick={() => setEnded(false)}>Reopen</button> : <h2>Open session</h2>}
      </>
    );
  }
  const view = render(<Session />);
  // Exercise already-in-flight completions independently of the runner's
  // duplicate-submission reservation: both retain the requesting generation.
  const oldEnd = current.end;
  const late = oldEnd(endResponse);
  await waitFor(() => expect(readingEnd).toHaveBeenCalledOnce());
  await act(async () => expect(await oldEnd(Response.json({ ended: true }))).toBe(true));
  fireEvent.click(view.getByRole('button', { name: 'Reopen' }));
  expect(current.generation).toBe(1);
  act(() => hint());
  fireEvent.click(
    await view.findByRole('button', { name: '外部ファイルをダウンロード: 通知.txt' }),
  );
  await waitFor(() => expect(readingFile).toHaveBeenCalledOnce());
  const replacement = current.signal;
  await act(async () => {
    releaseEnd();
    expect(await late).toBe(false);
  });
  expect(current.generation).toBe(1);
  expect(current.signal).toBe(replacement);
  expect(replacement.aborted).toBe(false);
  expect(view.getByRole('heading', { name: 'Open session' })).toBeTruthy();
  await act(async () => releaseFile());
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledOnce();
});

test.each(['authentication', 'project roundtrip', 'unmount'] as const)(
  'an old retirement callback loses authority on %s',
  (replacement) => {
    const fetcher = vi.fn<typeof fetch>();
    let current!: ReturnType<typeof useHostFeedbackSession>;
    function Session({ project }: { project: string }) {
      current = useHostFeedbackSession(project, fetcher);
      return null;
    }
    const view = render(<Session project={id} />);
    const previous = current.retire;
    if (replacement === 'authentication') authenticationChanged();
    else if (replacement === 'project roundtrip') {
      view.rerender(<Session project={fileToken} />);
      view.rerender(<Session project={id} />);
    } else view.unmount();
    expect(previous()).toBe(false);
    expect(current.signal.aborted).toBe(false);
    expect(current.generation).toBe(0);
  },
);

test('one feedback view follows the top native modal and survives closing a child without changing focus or ownership', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ entries: [message] }));
  const view = render(<HostFeedback id={id} fetcher={fetcher} />);
  act(() => hint());
  await view.findByRole('region', { name: '外部処理の通知とファイル' });
  const parent = document.createElement('dialog'),
    child = document.createElement('dialog');
  parent.open = true;
  child.open = true;
  try {
    act(() => document.body.append(parent));
    await waitFor(() =>
      expect(view.getByRole('region', { name: '外部処理の通知とファイル' }).closest('dialog')).toBe(
        parent,
      ),
    );
    act(() => document.body.append(child));
    await waitFor(() =>
      expect(view.getByRole('region', { name: '外部処理の通知とファイル' }).closest('dialog')).toBe(
        child,
      ),
    );
    act(() => child.remove());
    await waitFor(() =>
      expect(view.getByRole('region', { name: '外部処理の通知とファイル' }).closest('dialog')).toBe(
        parent,
      ),
    );
    act(() => parent.remove());
    await waitFor(() =>
      expect(
        view.getByRole('region', { name: '外部処理の通知とファイル' }).closest('dialog'),
      ).toBeNull(),
    );
    expect(view.getAllByRole('region', { name: '外部処理の通知とファイル' })).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(view.getByRole('region', { name: '外部処理の通知とファイル' }).textContent).toContain(
      message.message,
    );
  } finally {
    child.remove();
    parent.remove();
  }
});

test.each(['button', 'link'] as const)(
  'feedback %s uses the real top Modal keyboard handling exactly once, including all key guards',
  async (control) => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        entries: [
          message,
          {
            id: fileToken,
            expires: Date.now() + 600000,
            kind: 'url',
            url: 'https://example.test/notice',
          },
        ],
      }),
    );
    const help = vi.fn(),
      action = vi.fn(),
      close = vi.fn(),
      parent = vi.fn();
    const screen = (busy = false, child = true) => (
      <>
        <HostFeedback id={id} fetcher={fetcher} />
        <Modal title="Parent" onClose={parent} buttonKeys={{ F3: 'parent' }}>
          <button data-function-button="parent" onClick={parent}>
            Parent action
          </button>
          {child && (
            <Modal title="Record" busy={busy} onClose={close} buttonKeys={{ F3: 'check' }}>
              <button data-runtime-help onClick={help}>
                Help
              </button>
              <button data-function-button="check" disabled={busy} onClick={action}>
                Check
              </button>
            </Modal>
          )}
        </Modal>
      </>
    );
    const view = render(screen());
    act(() => hint());
    const panel = await view.findByRole('region', { name: '外部処理の通知とファイル' });
    await waitFor(() =>
      expect(panel.closest('dialog')).toBe(view.getByRole('dialog', { name: 'Record' })),
    );
    const target =
      control === 'button'
        ? view.getAllByRole('button', { name: 'この通知を確認済みにする' })[0]!
        : view.getByRole('link');
    target.focus();
    expect(document.activeElement).toBe(target);
    // F1 focuses the same in-dialog help control as any ordinary form field.
    fireEvent.keyDown(target, { key: 'F1' });
    expect(document.activeElement).toBe(view.getByRole('button', { name: 'Help' }));
    fireEvent.keyDown(target, { key: 'F3' });
    expect(action).toHaveBeenCalledTimes(1);
    for (const ignored of [
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { shiftKey: true },
      { repeat: true },
      { isComposing: true },
      { keyCode: 229 },
    ]) {
      target.focus();
      fireEvent.keyDown(target, { key: 'F1', ...ignored });
      expect(document.activeElement).toBe(target);
      fireEvent.keyDown(target, { key: 'F3', ...ignored });
      fireEvent.keyDown(target, { key: 'Escape', ...ignored });
    }
    expect(action).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    if (control === 'button') {
      for (const ignored of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }])
        expect(fireEvent.keyDown(target, { key: 'Enter', cancelable: true, ...ignored })).toBe(
          false,
        );
      expect(fireEvent.keyDown(target, { key: 'Enter', cancelable: true })).toBe(true);
    }
    view.rerender(screen(true));
    fireEvent.keyDown(target, { key: 'F3' });
    expect(action).toHaveBeenCalledTimes(1);
    if (control === 'button')
      expect(fireEvent.keyDown(target, { key: 'Enter', cancelable: true })).toBe(false);
    view.rerender(screen());
    fireEvent.keyDown(target, { key: 'Escape' });
    expect(close).toHaveBeenCalledTimes(1);
    expect(parent).not.toHaveBeenCalled();
    expect(help).not.toHaveBeenCalled(); // Non-anchor help is focused, never clicked.
    view.rerender(screen(false, false));
    await waitFor(() =>
      expect(view.getByRole('region', { name: '外部処理の通知とファイル' }).closest('dialog')).toBe(
        view.getByRole('dialog', { name: 'Parent' }),
      ),
    );
    fireEvent.keyDown(view.getAllByRole('button', { name: 'この通知を確認済みにする' })[0]!, {
      key: 'F3',
    });
    expect(parent).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledTimes(1);
  },
);

test('real Modal external content is removed on authentication replacement under StrictMode', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ entries: [message] }));
  const screen = () => (
    <StrictMode>
      <HostFeedback id={id} fetcher={fetcher} />
      <Modal title="Retained record" onClose={() => {}}>
        <input aria-label="Draft" defaultValue="keep" />
      </Modal>
    </StrictMode>
  );
  const view = render(screen());
  act(() => hint());
  await waitFor(() =>
    expect(view.getByRole('region', { name: '外部処理の通知とファイル' }).closest('dialog')).toBe(
      view.getByRole('dialog'),
    ),
  );
  authenticationChanged();
  view.rerender(screen());
  expect(view.queryByRole('region', { name: '外部処理の通知とファイル' })).toBeNull();
  expect((view.getByLabelText('Draft') as HTMLInputElement).value).toBe('keep');
});

test('malformed or active URL entries fail closed without rendering a link', async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      entries: [{ id: token, expires: 1, kind: 'url', url: 'javascript:alert(1)' }],
    }),
  );
  const view = render(<HostFeedback id={id} fetcher={fetcher} />);
  act(() => hint());
  expect((await view.findByRole('alert')).textContent).toContain('通知を確認できません');
  expect(view.queryByRole('link')).toBeNull();
});
