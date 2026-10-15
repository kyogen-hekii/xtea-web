// @vitest-environment jsdom
import { createPortal } from 'react-dom';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Modal } from './components';
import { RuntimeNavigationContext } from './RuntimeNavigationContext';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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

test('navigation and version-check suspension close the top-layer dialog without unmounting or cancelling its draft; recovery restores it', () => {
  const cancel = vi.fn();
  const edit = vi.fn();
  const screen = (visible: boolean, suspended = false) => (
    <RuntimeNavigationContext.Provider value={{ visible, suspended, edit }}>
      <Modal title="Waiting" onClose={cancel}>
        <input aria-label="Pending value" defaultValue="initial" />
      </Modal>
    </RuntimeNavigationContext.Provider>
  );
  const view = render(screen(true));
  const input = view.getByLabelText('Pending value') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'unsaved' } });
  fireEvent.click(view.getByText('入力を保持して編集へ'));
  expect(edit).toHaveBeenCalledOnce();
  view.rerender(screen(false));
  expect(view.container.querySelector('dialog')!.open).toBe(false);
  expect(input.value).toBe('unsaved');
  expect(cancel).not.toHaveBeenCalled();
  view.rerender(screen(true));
  expect(view.container.querySelector('dialog')!.open).toBe(true);
  expect(view.getByLabelText('Pending value')).toBe(input);
  expect(input.value).toBe('unsaved');
  expect(cancel).not.toHaveBeenCalled();
  view.rerender(screen(true, true));
  const dialog = view.container.querySelector('dialog')!;
  expect(dialog.open).toBe(false);
  expect(dialog.hasAttribute('inert')).toBe(true);
  fireEvent.keyDown(input, { key: 'Escape' });
  fireEvent(dialog, new Event('cancel'));
  expect(cancel).not.toHaveBeenCalled();
  view.rerender(screen(true, false));
  expect(dialog.open).toBe(true);
  expect(dialog.hasAttribute('inert')).toBe(false);
  expect(view.getByLabelText('Pending value')).toBe(input);
  expect(input.value).toBe('unsaved');
  view.unmount();
});

for (const portal of [false, true])
  test(`restoring nested ${portal ? 'portal' : 'DOM'} modals opens the parent first, retains drafts and the child's original opener`, () => {
    const opened: string[] = [];
    vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      opened.push(this.querySelector('h2')!.textContent!);
      this.open = true;
    });
    const cancelParent = vi.fn();
    const cancelChild = vi.fn();
    const screen = (visible: boolean, suspended = false, child = true) => {
      const confirmation = child && (
        <Modal title="Confirmation" onClose={cancelChild}>
          <input aria-label="Child draft" defaultValue="child" />
        </Modal>
      );
      return (
        <RuntimeNavigationContext.Provider value={{ visible, suspended }}>
          <Modal title="Parent" onClose={cancelParent}>
            <input aria-label="Parent draft" defaultValue="parent" />
            {portal ? createPortal(confirmation, window.document.body) : confirmation}
          </Modal>
        </RuntimeNavigationContext.Provider>
      );
    };
    // Simultaneous mounting must also honor ancestry despite child-first effects.
    const simultaneous = render(screen(true));
    expect(opened).toEqual(['Parent', 'Confirmation']);
    simultaneous.unmount();
    opened.length = 0;
    const view = render(screen(true, false, false));
    const parent = view.getByLabelText('Parent draft') as HTMLInputElement;
    fireEvent.change(parent, { target: { value: 'unsent parent' } });
    parent.focus();
    view.rerender(screen(true));
    const child = view.getByLabelText('Child draft') as HTMLInputElement;
    fireEvent.change(child, { target: { value: 'unsent child' } });
    expect(opened).toEqual(['Parent', 'Confirmation']);
    for (const [visible, suspended] of [
      [false, false],
      [true, true],
    ] as const) {
      view.rerender(screen(visible, suspended));
      const dialogs = [...window.document.querySelectorAll('dialog')];
      expect(dialogs.every((dialog) => !dialog.open && dialog.hasAttribute('inert'))).toBe(true);
      fireEvent.keyDown(child, { key: 'Escape' });
      fireEvent(dialogs[1]!, new Event('cancel'));
      expect(cancelChild).not.toHaveBeenCalled();
      opened.length = 0;
      view.rerender(screen(true));
      expect(opened).toEqual(['Parent', 'Confirmation']);
      expect(view.getByLabelText('Parent draft')).toBe(parent);
      expect(view.getByLabelText('Child draft')).toBe(child);
      expect(parent.value).toBe('unsent parent');
      expect(child.value).toBe('unsent child');
    }
    fireEvent.keyDown(child, { key: 'Escape' });
    expect(cancelChild).toHaveBeenCalledOnce();
    expect(cancelParent).not.toHaveBeenCalled();
    view.rerender(screen(true, false, false));
    expect(window.document.activeElement).toBe(parent);
  });
