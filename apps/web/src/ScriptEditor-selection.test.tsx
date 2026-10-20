// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { ScriptEditor } from './ScriptEditor';
import { scriptSyntaxFixture } from '../../../tests/fixtures/script-syntax';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup() {
  const queued: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    queued.push(callback);
    return queued.length;
  });
  const fixture = scriptSyntaxFixture('Caret');
  function Harness() {
    const [scripts, setScripts] = useState([{ ...fixture.valid, text: 'var a = 1;\nvar b = 2;' }]);
    return (
      <ScriptEditor scripts={scripts} onChange={setScripts} document={fixture.document} launcher />
    );
  }
  const view = render(<Harness />);
  view.container.querySelector<HTMLDetailsElement>('.script-definition')!.open = true;
  const code = view.getByRole('textbox', {
    name: /^スクリプト$/,
  }) as HTMLTextAreaElement;
  code.focus();
  code.setSelectionRange(11, 16);
  fireEvent.change(view.getByRole('combobox', { name: 'APIを挿入' }), {
    target: { value: 'session.' },
  });
  return {
    view,
    code,
    flush: () =>
      act(() => {
        for (const callback of queued.splice(0)) callback(0);
      }),
  };
}

test('a toolbar edit commits its caret before a newer select-all; a delayed frame cannot steal paste/completion selection', () => {
  const { view, code, flush } = setup();
  expect([code.selectionStart, code.selectionEnd]).toEqual([19, 19]);
  code.focus();
  code.setSelectionRange(0, code.value.length);
  const length = code.value.length;
  flush();
  expect([code.selectionStart, code.selectionEnd]).toEqual([0, length]);
  const next =
    code.value.slice(0, code.selectionStart) +
    'session.getTo' +
    code.value.slice(code.selectionEnd);
  fireEvent.change(code, { target: { value: next } });
  code.setSelectionRange(next.length, next.length);
  fireEvent.keyDown(code, { ctrlKey: true, key: ' ' });
  fireEvent.click(
    within(view.getByRole('listbox', { name: '補完候補' })).getByRole('option', {
      name: 'session.getToday()',
    }),
  );
  expect(code.value).toBe('session.getToday()');
});

test('a delayed toolbar edit cannot refocus the textarea after the user moves to script search', () => {
  const { view, code, flush } = setup();
  fireEvent.click(view.getByRole('button', { name: /^検索$/ }));
  const search = view.getByRole('textbox', { name: 'スクリプト内を検索' });
  search.focus();
  flush();
  expect(document.activeElement).toBe(search);
  expect(code.value).toContain('session.');
});
