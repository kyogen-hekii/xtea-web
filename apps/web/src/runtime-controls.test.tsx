// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { runtimeKeyDown, runtimeRowKeyDown, runtimeTabKeyDown } from './runtime-controls';

afterEach(cleanup);

test('shortcuts click enabled controls once, reject modifiers/repeat/IME and ignore a background dialog', () => {
  let calls = 0;
  const view = render(
    <dialog open onKeyDown={(event) => runtimeKeyDown(event, { F2: 'save', F3: 'blocked' })}>
      <input aria-label="draft" />
      <button data-function-button="save" onClick={() => calls++}>
        save
      </button>
      <button data-function-button="blocked" disabled onClick={() => calls++}>
        blocked
      </button>
    </dialog>,
  );
  const input = view.getByLabelText('draft');
  for (const modifiers of [
    { shiftKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
    { repeat: true },
    { isComposing: true },
  ])
    fireEvent.keyDown(input, { key: 'F2', ...modifiers });
  fireEvent.keyDown(input, { key: 'F3' });
  expect(calls).toBe(0);
  fireEvent.keyDown(input, { key: 'F2' });
  expect(calls).toBe(1);
  const child = window.document.createElement('dialog');
  child.setAttribute('open', '');
  window.document.body.append(child);
  fireEvent.keyDown(input, { key: 'F2' });
  expect(calls).toBe(1);
  child.remove();
});

test('checkbox Enter selection and arrows use row controls without stealing editable-field arrows', () => {
  const view = render(
    <div>
      <input aria-label="filter" />
      <table onKeyDown={runtimeRowKeyDown}>
        <tbody>
          <tr>
            <td>
              <input type="checkbox" data-row-control aria-label="row one" />
            </td>
          </tr>
          <tr>
            <td>
              <input type="checkbox" data-row-control aria-label="row two" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>,
  );
  const one = view.getByLabelText('row one'),
    two = view.getByLabelText('row two');
  one.focus();
  fireEvent.keyDown(one, { key: 'Enter' });
  expect((one as HTMLInputElement).checked).toBe(true);
  fireEvent.keyDown(one, { key: 'Enter', repeat: true });
  expect((one as HTMLInputElement).checked).toBe(true);
  fireEvent.keyDown(one, { key: 'ArrowDown' });
  expect(window.document.activeElement).toBe(two);
  view.getByLabelText('filter').focus();
  fireEvent.keyDown(view.getByLabelText('filter'), { key: 'ArrowDown' });
  expect(window.document.activeElement).toBe(view.getByLabelText('filter'));
});

test('tab arrows skip disabled tabs and ignore repeated navigation', () => {
  let selected = '';
  const view = render(
    <div role="tablist" onKeyDown={runtimeTabKeyDown}>
      <button role="tab" onClick={() => (selected = 'one')}>
        one
      </button>
      <button role="tab" disabled>
        blocked
      </button>
      <button role="tab" onClick={() => (selected = 'three')}>
        three
      </button>
    </div>,
  );
  const tabs = view.getAllByRole('tab');
  tabs[0]!.focus();
  fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight', repeat: true });
  expect(selected).toBe('');
  fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight' });
  expect(selected).toBe('three');
  expect(window.document.activeElement).toBe(tabs[2]);
});
