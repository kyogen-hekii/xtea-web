// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { RuntimeOutputMenu } from './RuntimeOutputMenu';
afterEach(cleanup);
const actions = [{ id: 'slot', caption: 'Excel', enabled: true }];
const table = (
  <table>
    <tbody>
      <tr>
        <td>
          <button>row</button>
        </td>
      </tr>
    </tbody>
  </table>
);

test('table popup and keyboard menu invoke the same slot; Escape closes only the menu and restores focus', () => {
  const output = vi.fn(),
    parentKey = vi.fn();
  const view = render(
    <div onKeyDown={parentKey}>
      <RuntimeOutputMenu actions={actions} busy={false} onOutput={output}>
        {table}
      </RuntimeOutputMenu>
    </div>,
  );
  const row = view.getByRole('button', { name: 'row' });
  row.focus();
  fireEvent.contextMenu(row, { clientX: 900, clientY: 900 });
  const item = view.getByRole('menuitem', { name: 'Excel' });
  expect(document.activeElement).toBe(item);
  fireEvent.keyDown(item, { key: 'Escape' });
  expect(view.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(row);
  expect(parentKey).not.toHaveBeenCalled();
  expect(output).not.toHaveBeenCalled();
  fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
  fireEvent.click(view.getByRole('menuitem', { name: 'Excel' }));
  expect(output).toHaveBeenCalledExactlyOnceWith('slot');
  expect(view.queryByRole('menu')).toBeNull();
});
test('disabled slots remain visible, busy screens and non-table inputs do not hijack context menus', () => {
  const output = vi.fn();
  const view = render(
    <RuntimeOutputMenu
      actions={[{ ...actions[0]!, enabled: false }]}
      busy={false}
      onOutput={output}
    >
      <input aria-label="filter" />
      {table}
    </RuntimeOutputMenu>,
  );
  fireEvent.contextMenu(view.getByRole('textbox'));
  expect(view.queryByRole('menu')).toBeNull();
  fireEvent.contextMenu(view.getByRole('button', { name: 'row' }));
  expect(view.getByRole('menuitem').hasAttribute('disabled')).toBe(true);
  fireEvent.keyDown(view.getByRole('menu'), { key: 'Escape' });
  expect(view.queryByRole('menu')).toBeNull();
  view.rerender(
    <RuntimeOutputMenu actions={actions} busy={true} onOutput={output}>
      {table}
    </RuntimeOutputMenu>,
  );
  fireEvent.contextMenu(view.getByRole('button', { name: 'row' }));
  expect(view.queryByRole('menu')).toBeNull();
  expect(output).not.toHaveBeenCalled();
});
