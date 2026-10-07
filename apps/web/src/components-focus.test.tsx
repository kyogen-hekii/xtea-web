// @vitest-environment jsdom
import { useEffect, useRef } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { Modal } from './components';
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

test('ready restores remembered input, prioritizes errors, skips disabled input and resets on mode change', () => {
  const view = render(<Screen busy={false} mode="EDIT" />);
  const note = view.getByLabelText('Description') as HTMLTextAreaElement;
  const quantity = view.getByLabelText('Quantity');
  expect(window.document.activeElement).toBe(quantity);
  note.focus();
  fireEvent.input(note, { target: { value: 'held draft' } });
  view.rerender(<Screen busy mode="EDIT" />);
  view.rerender(<Screen busy={false} mode="EDIT" />);
  expect(window.document.activeElement).toBe(note);
  expect(note.value).toBe('held draft');
  view.rerender(<Screen busy mode="EDIT" invalid />);
  view.rerender(<Screen busy={false} mode="EDIT" invalid />);
  expect(window.document.activeElement).toBe(quantity);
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
