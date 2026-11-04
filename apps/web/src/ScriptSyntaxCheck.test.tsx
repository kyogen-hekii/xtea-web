// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ScriptSyntaxCheck } from './ScriptSyntaxCheck';
import type { ScriptSyntaxVerdict } from './script-syntax';

// requestScriptSyntax is held by the test: each check pushes its resolver like a held route.
const mocks = vi.hoisted(() => ({ resolvers: [] as Array<(verdict: unknown) => void> }));
vi.mock('./script-syntax', () => ({
  requestScriptSyntax: () =>
    new Promise((resolve) => {
      mocks.resolvers.push(resolve);
    }),
}));

function renderCheck(props: { text: string; identity: string }) {
  return render(
    <StrictMode>
      <ScriptSyntaxCheck
        name="同じ名前のルール"
        scriptId="SCRIPT_1"
        onNavigate={() => {}}
        {...props}
      />
    </StrictMode>,
  );
}

function rerenderCheck(
  view: ReturnType<typeof renderCheck>,
  props: { text: string; identity: string },
) {
  view.rerender(
    <StrictMode>
      <ScriptSyntaxCheck
        name="同じ名前のルール"
        scriptId="SCRIPT_1"
        onNavigate={() => {}}
        {...props}
      />
    </StrictMode>,
  );
}

function button(view: ReturnType<typeof renderCheck>) {
  return view.getByRole('button', { name: '構文を検査' }) as HTMLButtonElement;
}

afterEach(() => {
  mocks.resolvers.length = 0;
  cleanup();
});

describe('ScriptSyntaxCheck lifetime', () => {
  test('RV-01 Web-only syntax is a compatibility notice, not an invalid result', async () => {
    const view = renderCheck({ text: 'const modern=1;', identity: 'ctx:S' });
    fireEvent.click(button(view));
    await act(async () => {
      mocks.resolvers[0]!({
        kind: 'web-only',
        message: 'original engine rejects',
        line: 1,
        column: 1,
        selectionStart: 0,
        selectionEnd: 1,
      } satisfies ScriptSyntaxVerdict);
    });
    expect(view.getByRole('status').textContent).toContain('互換性の注意');
    expect(view.container.querySelector('.script-syntax-result.web-only')).not.toBeNull();
    expect(view.container.querySelector('.script-syntax-result.invalid')).toBeNull();
    expect(view.getByRole('button', { name: '行1 列1 へ移動' })).toBeTruthy();
  });
  test('resolves a check under StrictMode double-mount: cleanup does not strand the pending state', async () => {
    const view = renderCheck({ text: 'var x = ;', identity: 'ctx:SCRIPT_1' });
    // StrictMode runs effect setup→cleanup→setup; the second setup must re-arm the lifetime.
    fireEvent.click(button(view));
    await waitFor(() => expect(mocks.resolvers).toHaveLength(1));
    expect(button(view).disabled).toBe(true); // pending
    await act(async () => {
      mocks.resolvers[0]!({ kind: 'valid' } satisfies ScriptSyntaxVerdict);
    });
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toContain('構文エラーは見つかりませんでした'),
    );
    expect(button(view).disabled).toBe(false); // pending was released
  });

  test('a held response is discarded by an edit round-trip back to the same text', async () => {
    const view = renderCheck({ text: 'var x = ;', identity: 'ctx:SCRIPT_1' });
    fireEvent.click(button(view)); // held response for `var x = ;`
    await waitFor(() => expect(mocks.resolvers).toHaveLength(1));
    rerenderCheck(view, { text: 'var y = (', identity: 'ctx:SCRIPT_1' });
    rerenderCheck(view, { text: 'var x = ;', identity: 'ctx:SCRIPT_1' }); // edited back: still a stale generation
    await act(async () => {
      mocks.resolvers[0]!({
        kind: 'invalid',
        message: 'おそい応答',
        line: 1,
        column: 9,
        selectionStart: 8,
        selectionEnd: 9,
      } satisfies ScriptSyntaxVerdict);
    });
    expect(view.container.querySelector('.script-syntax-result')).toBeNull(); // never revived
    expect(button(view).disabled).toBe(false);
    // A fresh check still works and adopts its own verdict.
    fireEvent.click(button(view));
    await waitFor(() => expect(mocks.resolvers).toHaveLength(2));
    await act(async () => {
      mocks.resolvers[1]!({ kind: 'valid' } satisfies ScriptSyntaxVerdict);
    });
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toContain('構文エラーは見つかりませんでした'),
    );
  });

  test('a held response is discarded when the slot is replaced, even with identical text', async () => {
    const view = renderCheck({ text: 'var x = ;', identity: 'ctx:SCRIPT_1' });
    fireEvent.click(button(view));
    await waitFor(() => expect(mocks.resolvers).toHaveLength(1));
    rerenderCheck(view, { text: 'var x = ;', identity: 'next:SCRIPT_1' }); // 文書差替え・再取込の境界
    await act(async () => {
      mocks.resolvers[0]!({ kind: 'valid' } satisfies ScriptSyntaxVerdict);
    });
    expect(view.container.querySelector('.script-syntax-result')).toBeNull();
    expect(button(view).disabled).toBe(false);
  });
});
