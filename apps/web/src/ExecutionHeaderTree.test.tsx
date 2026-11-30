// @vitest-environment jsdom
import { cleanup, render, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ExecutionHeaderTree } from './ExecutionHeaderTree';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('unconfigured tree icons are decorative, local, and do not request assets', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const { container } = render(
    <ExecutionHeaderTree
      tree={{
        direction: 'forward',
        selected: 'root',
        root: {
          id: 'root',
          label: 'Root',
          status: 'available',
          children: [
            { id: 'missing', label: 'Missing', status: 'missing' },
            { id: 'cycle', label: 'Cycle', status: 'cycle' },
          ],
        },
      }}
      navigate={vi.fn()}
      busy={false}
      projectId="any-project"
      folder=""
    />,
  );
  const tree = within(container).getByRole('navigation');
  expect(within(tree).getByRole('button', { name: 'Root' }).getAttribute('aria-current')).toBe(
    'true',
  );
  expect(
    Array.from(tree.querySelectorAll('[data-tree-default-icon]'), (el) =>
      el.getAttribute('aria-hidden'),
    ),
  ).toEqual(['true', 'true', 'true']);
  expect(fetch).not.toHaveBeenCalled();
});
