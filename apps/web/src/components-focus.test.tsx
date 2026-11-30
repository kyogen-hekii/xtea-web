// @vitest-environment jsdom
import { useEffect, useRef } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import {
  LiveStatus,
  Modal,
  ScrollRegion,
  RuntimeTimerStopContext,
  RuntimeAncestorTimerStopContext,
} from './components';
import { modelerSlideKey } from './modeler-slide-keys';
import { ExecutionOption } from './ExecutionOption';
import { ExecutionHeaderTree } from './ExecutionHeaderTree';
import { RuntimeNavigationContext } from './RuntimeNavigationContext';
import { RuntimeFocusProvider } from './runtime-controls';

// jsdom has no native modal/visibility implementation. Keep the production focus
// eligibility checks, including fieldset-disabled controls and hidden panels.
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
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (
    this: HTMLElement,
  ) {
    return (this.closest('dialog[open]') && !this.closest('[hidden]')
      ? [new DOMRect(0, 0, 100, 20)]
      : []) as unknown as DOMRectList;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test.each([false, true])(
  'same-name options retain the selected index and Enter reply after suspension (launcher focus provider: %s)',
  (provider) => {
    const reply = vi.fn();
    const screen = (suspended: boolean) => {
      const content = (
        <RuntimeNavigationContext.Provider value={{ visible: true, suspended, edit: () => {} }}>
          <ExecutionOption
            dialog={{
              kind: 'option',
              title: 'Choice',
              message: '',
              options: ['Continue', 'Continue'],
              fields: [],
            }}
            busy={false}
            error=""
            onReply={reply}
          />
        </RuntimeNavigationContext.Provider>
      );
      return provider ? <RuntimeFocusProvider>{content}</RuntimeFocusProvider> : content;
    };
    const view = render(screen(true));
    view.rerender(screen(false));
    const choices = view.getAllByRole('button', { name: 'Continue' });
    expect(window.document.activeElement).toBe(choices[0]);
    choices[1]!.focus();
    view.rerender(screen(true));
    view.rerender(screen(false));
    expect(window.document.activeElement).toBe(choices[1]);
    expect(choices[1]!.getAttribute('aria-pressed')).toBe('true');
    expect(choices[0]!.getAttribute('aria-pressed')).toBe('false');
    fireEvent.keyDown(window.document.activeElement!, { key: 'Enter' });
    expect(reply).toHaveBeenCalledExactlyOnceWith(false, 1);
  },
);

test('timer Stop is opt-in, remains operable while a child is busy, and never replies to the dialog', () => {
  const stop = vi.fn();
  const reply = vi.fn();
  const screen = (enabled: boolean, busy: boolean) => (
    <RuntimeTimerStopContext.Provider value={enabled ? stop : undefined}>
      <ExecutionOption
        dialog={{ kind: 'option', title: 'Child', message: '', options: ['Continue'], fields: [] }}
        busy={busy}
        error=""
        onReply={reply}
      />
    </RuntimeTimerStopContext.Provider>
  );
  const view = render(screen(true, true));
  const button = view.getByRole('button', { name: 'タイマー停止' });
  expect(button.hasAttribute('disabled')).toBe(false);
  expect(fireEvent.keyDown(button, { key: 'Enter', cancelable: true })).toBe(true);
  expect(fireEvent.keyDown(button, { key: 'Enter', cancelable: true, repeat: true })).toBe(false);
  fireEvent.click(button);
  expect(stop).toHaveBeenCalledOnce();
  expect(reply).not.toHaveBeenCalled();
  view.rerender(screen(false, false));
  expect(view.queryByRole('button', { name: 'タイマー停止' })).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'Continue' }));
  expect(reply).toHaveBeenCalledExactlyOnceWith(false, 0);
});

test('nested ancestor Stop remains distinct from the active timer and never replies to a busy dialog', () => {
  const childStop = vi.fn();
  const parentStop = vi.fn();
  const reply = vi.fn();
  const view = render(
    <RuntimeTimerStopContext.Provider value={childStop}>
      <RuntimeAncestorTimerStopContext.Provider
        value={[{ title: 'Parent', generation: 7, stop: parentStop }]}
      >
        <ExecutionOption
          dialog={{
            kind: 'option',
            title: 'Child',
            message: '',
            options: ['Continue'],
            fields: [],
          }}
          busy={true}
          error=""
          onReply={reply}
        />
      </RuntimeAncestorTimerStopContext.Provider>
    </RuntimeTimerStopContext.Provider>,
  );
  const parent = view.getByRole('button', { name: '親の予約を停止: Parent' });
  expect(parent.hasAttribute('disabled')).toBe(false);
  fireEvent.click(parent);
  expect(parentStop).toHaveBeenCalledOnce();
  expect(childStop).not.toHaveBeenCalled();
  expect(reply).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: 'タイマー停止' }));
  expect(childStop).toHaveBeenCalledOnce();
  expect(reply).not.toHaveBeenCalled();
});

type State = {
  busy: boolean;
  mode: string;
  interact?: boolean;
  invalid?: boolean;
  noteDisabled?: boolean;
};
function Fields({ busy, interact, invalid, noteDisabled }: State) {
  const note = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // Deterministically take user focus once a delayed reply enables the fields,
    // before the parent's passive effects. A late restore must not steal it.
    if (!busy && interact) note.current!.focus();
  }, [busy, interact]);
  return (
    <fieldset disabled={busy}>
      <input aria-label="Quantity" aria-invalid={!!invalid} defaultValue="2" />
      <textarea
        ref={note}
        aria-label="Description"
        disabled={noteDisabled}
        defaultValue="original"
      />
      <input aria-label="Hidden field" hidden />
    </fieldset>
  );
}
function Screen(props: State) {
  return (
    <RuntimeFocusProvider>
      <Modal title="Record" busy={props.busy} focusResetKey={props.mode} onClose={() => {}}>
        <Fields {...props} />
        <button disabled={props.busy}>Save</button>
      </Modal>
    </RuntimeFocusProvider>
  );
}

test('ready/mode focus settles before interaction, never redirects input or resets its caret', () => {
  const view = render(<Screen busy mode="DISPLAY" />);
  // Model a reply enabling the same mounted modal and changing DISPLAY to EDIT.
  view.rerender(<Screen busy={false} mode="EDIT" interact />);
  const note = view.getByLabelText('Description') as HTMLTextAreaElement;
  const quantity = view.getByLabelText('Quantity') as HTMLInputElement;
  expect(window.document.activeElement).toBe(note);
  fireEvent.input(window.document.activeElement!, { target: { value: 'user draft' } });
  note.setSelectionRange(2, 5);
  view.rerender(<Screen busy={false} mode="EDIT" interact />);
  expect(window.document.activeElement).toBe(note);
  expect(note.value).toBe('user draft');
  expect([note.selectionStart, note.selectionEnd]).toEqual([2, 5]);
  expect(quantity.value).toBe('2');
});

test('ready restores remembered input without scrolling, reveals errors, skips disabled input and resets on mode change', () => {
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  const view = render(<Screen busy={false} mode="EDIT" />);
  const note = view.getByLabelText('Description') as HTMLTextAreaElement;
  const quantity = view.getByLabelText('Quantity');
  expect(window.document.activeElement).toBe(quantity);
  note.focus();
  fireEvent.input(note, { target: { value: 'held draft' } });
  view.rerender(<Screen busy mode="EDIT" />);
  view.rerender(<Screen busy={false} mode="EDIT" />);
  expect(window.document.activeElement).toBe(note);
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  expect(note.value).toBe('held draft');
  view.rerender(<Screen busy mode="EDIT" invalid />);
  view.rerender(<Screen busy={false} mode="EDIT" invalid />);
  expect(window.document.activeElement).toBe(quantity);
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: false });
  view.rerender(<Screen busy={false} mode="EDIT" />);
  note.focus();
  view.rerender(<Screen busy mode="EDIT" noteDisabled />);
  view.rerender(<Screen busy={false} mode="EDIT" noteDisabled />);
  expect(window.document.activeElement).toBe(quantity);
  view.rerender(<Screen busy={false} mode="EDIT" />);
  note.focus();
  view.rerender(<Screen busy={false} mode="COPY" />);
  expect(window.document.activeElement).toBe(quantity);
  expect(note.value).toBe('held draft');
});

function RequestScreen({ request, invalid = false }: { request?: string; invalid?: boolean }) {
  return (
    <RuntimeFocusProvider>
      {request && (
        <Modal key={request} title="Same input" focusResetKey={request} onClose={() => {}}>
          <input aria-label="Code" />
          <input aria-label="Amount" aria-invalid={invalid} />
          <button>Cancel input</button>
        </Modal>
      )}
    </RuntimeFocusProvider>
  );
}

test('RV-RTF-1111A-05 new request remount cannot inherit the previous same-title Cancel focus', () => {
  const view = render(<RequestScreen request="first" />);
  expect(window.document.activeElement).toBe(view.getByLabelText('Code'));
  view.getByRole('button', { name: 'Cancel input' }).focus();
  view.rerender(<RequestScreen />);
  view.rerender(<RequestScreen request="retry" />);
  expect(window.document.activeElement).toBe(view.getByLabelText('Code'));
  // A different new request still prioritizes its invalid control over first field.
  view.rerender(<RequestScreen request="rejected" invalid />);
  expect(window.document.activeElement).toBe(view.getByLabelText('Amount'));
});

test('RV-RTF-1111A-05 restoring the same request after a same-title child preserves its own field memory', () => {
  const view = render(<RequestScreen request="parent" />);
  view.getByLabelText('Amount').focus();
  view.rerender(<RequestScreen request="child" />);
  expect(window.document.activeElement).toBe(view.getByLabelText('Code'));
  view.getByRole('button', { name: 'Cancel input' }).focus();
  view.rerender(<RequestScreen />);
  view.rerender(<RequestScreen request="parent" />);
  expect(window.document.activeElement).toBe(view.getByLabelText('Amount'));
  // Temporary removal/recovery of that same request is restoration, not a fresh request.
  view.rerender(<RequestScreen />);
  view.rerender(<RequestScreen request="parent" />);
  expect(window.document.activeElement).toBe(view.getByLabelText('Amount'));
});

test('closing a modal returns focus to its connected enabled opener', () => {
  const opener = window.document.createElement('button');
  window.document.body.append(opener);
  opener.focus();
  const view = render(<Screen busy={false} mode="EDIT" />);
  expect(window.document.activeElement).toBe(view.getByLabelText('Quantity'));
  view.unmount();
  expect(window.document.activeElement).toBe(opener);
  opener.remove();
});

test('modal Escape has its own whole-dialog route, including heading focus; close click remains distinct', () => {
  const close = vi.fn(),
    escape = vi.fn();
  const view = render(
    <Modal title="Batch" onClose={close} onEscape={escape}>
      <input aria-label="Detail" />
    </Modal>,
  );
  const headingClose = view.getByRole('button', { name: /^閉じる$/ });
  headingClose.focus();
  fireEvent.keyDown(headingClose, { key: 'Escape' });
  expect(escape).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(view.getByLabelText('Detail'), { key: 'Escape' });
  expect(escape).toHaveBeenCalledTimes(2);
  fireEvent.click(headingClose);
  expect(close).toHaveBeenCalledTimes(1);
  expect(escape).toHaveBeenCalledTimes(2);
  fireEvent(
    view.getByRole('dialog', { name: 'Batch' }),
    new Event('cancel', { bubbles: true, cancelable: true }),
  );
  expect(escape).toHaveBeenCalledTimes(3);
});

test('modal names pending status and blocks native IME/repeat Enter without stealing child keys', () => {
  const screen = (busy = false, child = false) => (
    <Modal title="Parent" busy={busy} onClose={() => {}}>
      <input aria-label="Draft" />
      <button>Commit</button>
      {child && (
        <Modal title="Child" onClose={() => {}}>
          <button>Child commit</button>
        </Modal>
      )}
    </Modal>
  );
  const view = render(screen());
  const commit = view.getByRole('button', { name: 'Commit' });
  for (const ignored of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }])
    expect(fireEvent.keyDown(commit, { key: 'Enter', ...ignored })).toBe(false);
  expect(fireEvent.keyDown(commit, { key: 'Enter' })).toBe(true);
  view.rerender(screen(true));
  expect(view.getByRole('dialog', { name: 'Parent' }).getAttribute('aria-busy')).toBe('true');
  expect(view.getByRole('status').textContent).toContain('処理しています');
  expect(fireEvent.keyDown(commit, { key: 'Enter' })).toBe(false);
  view.rerender(screen(false, true));
  // Parent capture must not prevent native Enter activation in a nested child.
  expect(
    fireEvent.keyDown(view.getByRole('button', { name: 'Child commit' }), { key: 'Enter' }),
  ).toBe(true);
});

test('full-screen slide keys and native cancel belong to the active dialog', () => {
  const step = vi.fn(),
    close = vi.fn(),
    closePrint = vi.fn();
  const screen = (printing: boolean) => (
    <Modal
      title="Slides"
      fullScreen
      onClose={close}
      onScreenKeyDown={(event) => {
        const next = modelerSlideKey(event, 1, 4);
        if (next !== undefined) step(next);
      }}
    >
      <button data-modal-initial-focus>Slideshow</button>
      <input aria-label="Notes" />
      <ScrollRegion label="Wide comparison">Contents</ScrollRegion>
      {printing && (
        <Modal title="Print" onClose={closePrint}>
          <button>Printer</button>
        </Modal>
      )}
    </Modal>
  );
  const view = render(screen(false));
  const button = view.getByRole('button', { name: 'Slideshow' });
  expect(button).toBe(window.document.activeElement);
  expect(view.getByRole('dialog', { name: 'Slides' }).classList.contains('modal-fullscreen')).toBe(
    true,
  );
  expect(view.getByRole('region', { name: 'Wide comparison' }).tabIndex).toBe(0);
  for (const target of [view.getByLabelText('Notes'), view.getByRole('region'), button])
    fireEvent.keyDown(target, { key: 'ArrowRight', ctrlKey: target === button });
  for (const ignored of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }])
    fireEvent.keyDown(button, { key: 'ArrowRight', ...ignored });
  expect(step).not.toHaveBeenCalled();
  fireEvent.keyDown(button, { key: 'ArrowRight' });
  fireEvent.keyDown(button, { key: 'ArrowRight', shiftKey: true });
  expect(step.mock.calls).toEqual([[2], [4]]);
  view.rerender(screen(true));
  fireEvent.keyDown(view.getByRole('button', { name: 'Printer' }), { key: 'ArrowLeft' });
  expect(step).toHaveBeenCalledTimes(2);
  fireEvent(
    view.getByRole('dialog', { name: 'Print' }),
    new Event('cancel', { bubbles: true, cancelable: true }),
  );
  expect(closePrint).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  view.rerender(screen(false));
  expect(window.document.activeElement).toBe(button);
});

test('XF300 disclosure retains focus through an empty async expansion and refuses busy activation', () => {
  const navigate = vi.fn();
  const presentation = (busy: boolean, loaded: boolean) => (
    <Modal title="Header" busy={busy} onClose={() => {}}>
      <ExecutionHeaderTree
        projectId="test"
        folder=""
        busy={busy}
        navigate={navigate}
        tree={{
          direction: 'forward',
          selected: 'a',
          root: {
            id: 'a',
            label: 'Assembly A',
            status: 'available',
            children: loaded ? [] : undefined,
          },
        }}
      />
      <input aria-label="Notes" />
    </Modal>
  );
  const view = render(presentation(false, false));
  const expand = view.getByRole('button', { name: '展開: Assembly A' });
  expand.focus();
  fireEvent.click(expand);
  expect(navigate).toHaveBeenCalledExactlyOnceWith('headerTreeExpand', 'a');
  view.rerender(presentation(true, false));
  fireEvent.click(expand);
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(view.getByText('構成ツリーを更新しています…').getAttribute('aria-live')).toBe('polite');
  view.rerender(presentation(false, true));
  expect(view.getByRole('button', { name: '子項目なし: Assembly A' })).toBe(expand);
  expect(expand.getAttribute('aria-expanded')).toBe('false');
  expect(expand.getAttribute('aria-disabled')).toBe('true');
  expect(window.document.activeElement).toBe(expand);
  expect(view.getByText('Assembly A: 子項目 0 件')).toBeTruthy();
});

test('polite status updates the same mounted region without moving focus', () => {
  const withStatus = (message: string) => (
    <>
      <button>Export</button>
      <LiveStatus message={message} />
    </>
  );
  const view = render(withStatus(''));
  const status = view.container.querySelector('[aria-live="polite"]');
  const trigger = view.getByRole('button', { name: 'Export' });
  trigger.focus();
  for (const text of ['Preparing', 'Download started']) {
    view.rerender(withStatus(text));
    expect(view.container.querySelector('[aria-live="polite"]')).toBe(status);
    expect(status?.textContent).toBe(text);
    expect(window.document.activeElement).toBe(trigger);
  }
});

test('modal does not cancel when a child has already consumed Escape', () => {
  const close = vi.fn();
  const view = render(
    <Modal title="Consumed key" onClose={close}>
      <input aria-label="Consumed" onKeyDown={(event) => event.preventDefault()} />
    </Modal>,
  );
  fireEvent.keyDown(view.getByLabelText('Consumed'), { key: 'Escape' });
  expect(close).not.toHaveBeenCalled();
});

test('modal Escape route respects busy, modifiers, repeat, composition and the topmost dialog', () => {
  const close = vi.fn(),
    escape = vi.fn();
  const screen = (busy = false, child = false) => (
    <>
      <Modal title="Parent" busy={busy} onClose={close} onEscape={escape}>
        <input aria-label="Parent detail" />
      </Modal>
      {child && (
        <Modal title="Child" onClose={() => {}}>
          <input aria-label="Child detail" />
        </Modal>
      )}
    </>
  );
  const view = render(screen());
  const input = view.getByLabelText('Parent detail');
  for (const ignored of [
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { shiftKey: true },
    { repeat: true },
    { isComposing: true },
    { keyCode: 229 },
  ])
    fireEvent.keyDown(input, { key: 'Escape', ...ignored });
  expect(escape).not.toHaveBeenCalled();
  view.rerender(screen(true));
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(escape).not.toHaveBeenCalled();
  view.rerender(screen(false, true));
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(escape).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  view.rerender(screen());
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(escape).toHaveBeenCalledTimes(1);
});
