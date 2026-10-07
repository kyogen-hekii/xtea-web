// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { PromptListFilter } from './PromptListFilter';
import type { PromptList } from '@xtea/model';

afterEach(cleanup);
function Control({ list }: { list: PromptList }) {
  const [value, setValue] = useState<string | null>();
  return (
    <PromptListFilter
      list={list}
      caption="候補"
      value={value}
      onChange={setValue}
      disabled={false}
    />
  );
}
test('assist keyboard uses case-sensitive prefixes, Right completion, arrows, Enter, Escape and editable new entries', () => {
  const view = render(
    <Control
      list={{
        mode: 'assist',
        source: 'records',
        items: ['Alpha', 'Alpine', 'beta'].map((value) => ({ value, label: value })),
      }}
    />,
  );
  const input = view.getByRole('combobox') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'Al' } });
  expect(view.getAllByRole('option').map((option) => option.textContent)).toEqual([
    'Alpha',
    'Alpine',
  ]);
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(input.value).toBe('Alpine');
  expect(view.queryByRole('listbox')).toBeNull();
  fireEvent.change(input, { target: { value: 'Al' } });
  fireEvent.keyDown(input, { key: 'ArrowRight' });
  expect(input.value).toBe('Alpha');
  fireEvent.change(input, { target: { value: 'Al' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(input.value).toBe('Al');
  expect(view.queryByRole('listbox')).toBeNull();
  fireEvent.change(input, { target: { value: 'al' } });
  expect(view.queryByRole('listbox')).toBeNull();
  fireEvent.change(input, { target: { value: 'Arbitrary' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.change(input, { target: { value: 'Arb' } });
  expect(view.getByRole('option').textContent).toBe('Arbitrary');
});

test('optional has blank, required initializes to first defined item without blank; empty required is disabled', () => {
  const items = [
    { value: 'Z', label: '最後' },
    { value: 'A', label: '最初' },
  ];
  const view = render(<Control list={{ mode: 'required', source: 'values', items }} />);
  expect((view.getByRole('combobox') as HTMLSelectElement).value).toBe('0');
  expect(view.getAllByRole('option').map((option) => option.textContent)).toEqual(['最後', '最初']);
  view.rerender(<Control list={{ mode: 'optional', source: 'kubun', items }} />);
  expect(view.getAllByRole('option').map((option) => option.textContent)).toEqual([
    '指定なし',
    '最後',
    '最初',
  ]);
  view.rerender(<Control list={{ mode: 'required', source: 'kubun', items: [] }} />);
  expect((view.getByRole('combobox') as HTMLSelectElement).disabled).toBe(true);
  expect(view.getByRole('option').textContent).toBe('候補がありません');
});
