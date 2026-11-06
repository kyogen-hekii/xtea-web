// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { recordButtons, recordButtonKeys } from '@xtea/model';
import { o09EditorDefinition } from '../../../tests/fixtures/o09-editor-outcomes';
import { runtimeKeyDown } from './runtime-controls';

afterEach(cleanup);

test.each(['Web', 'imported'] as const)(
  'O09 R31 %s dispatches defined function keys through enabled controls and respects busy and modal ownership',
  (route) => {
    const definition = o09EditorDefinition(route === 'imported'),
      doc = definition.documents[0]!;
    const fn = doc.functions.find((fn) => fn.type === 'XF200')!;
    fn.buttons = [
      { action: 'EDIT', caption: 'Edit record', number: '2', position: 0 },
      { action: 'DELETE', caption: 'Blocked delete', number: '3', position: 1 },
      { action: 'EXIT', caption: 'Close record', number: '12', position: 2 },
    ];
    const buttons = recordButtons(fn, 'DISPLAY', { DISABLED_BUTTON_LIST: '3' });
    const keys = recordButtonKeys(doc, fn, { mode: 'DISPLAY', buttons });
    const actions: string[] = [];
    const screen = (busy: boolean) => (
      <dialog open aria-label={fn.name} onKeyDown={(event) => runtimeKeyDown(event, keys, busy)}>
        <label>
          Record draft
          <input />
        </label>
        {buttons.map((button) => (
          <button
            key={button.id}
            data-function-button={button.id}
            disabled={!button.enabled || busy}
            onClick={() => actions.push(button.action!)}
          >
            {button.caption}
          </button>
        ))}
      </dialog>
    );
    const view = render(screen(false)),
      input = view.getByLabelText('Record draft');
    expect(view.getByRole('dialog', { name: fn.name }).hasAttribute('open')).toBe(true);
    fireEvent.keyDown(input, { key: 'F2' });
    expect(actions).toEqual(['edit']);
    fireEvent.keyDown(input, { key: 'F3' });
    fireEvent.click(view.getByRole('button', { name: 'Blocked delete' }));
    for (const extra of [
      { repeat: true },
      { isComposing: true },
      { ctrlKey: true },
      { shiftKey: true },
    ])
      fireEvent.keyDown(input, { key: 'F2', ...extra });
    expect(actions).toEqual(['edit']);
    fireEvent.keyDown(input, { key: 'F12' });
    expect(actions).toEqual(['edit', 'close']);
    view.rerender(screen(true));
    fireEvent.keyDown(input, { key: 'F2' });
    expect(actions).toEqual(['edit', 'close']);
    view.rerender(screen(false));
    const child = document.createElement('dialog');
    child.setAttribute('open', '');
    document.body.append(child);
    try {
      fireEvent.keyDown(input, { key: 'F2' });
      expect(actions).toEqual(['edit', 'close']);
    } finally {
      child.remove();
    }
    fireEvent.keyDown(input, { key: 'F2' });
    expect(actions).toEqual(['edit', 'close', 'edit']);
  },
);
