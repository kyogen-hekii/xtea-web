import { describe, expect, test, vi } from 'vitest';
import { clampSelection, toDomOffset, requestScriptSyntax } from './script-syntax';
const transport = vi.hoisted(() => ({ reply: {} as unknown }));
vi.mock('./api', () => ({
  api: { api: { 'script-syntax': { $post: async () => transport.reply } } },
  readResponse: async (reply: unknown) => reply,
}));
test('RV-01 the client preserves Web-only compatibility metadata and fails closed on contradictory replies', async () => {
  transport.reply = {
    ok: true,
    classification: 'web-only',
    message: 'compatibility notice',
    line: 2,
    column: 3,
    selectionStart: 5,
    selectionEnd: 6,
  };
  expect(await requestScriptSyntax('const modern=1;')).toEqual({
    kind: 'web-only',
    message: 'compatibility notice',
    line: 2,
    column: 3,
    selectionStart: 5,
    selectionEnd: 6,
  });
  transport.reply = { ok: true };
  expect(await requestScriptSyntax('var common=1;')).toEqual({ kind: 'valid' });
  transport.reply = { ok: false, classification: 'web-only' };
  expect(await requestScriptSyntax('const modern=1;')).toMatchObject({ kind: 'unavailable' });
  transport.reply = { ok: false, classification: 'unknown' };
  expect(await requestScriptSyntax('var x=;')).toMatchObject({ kind: 'unavailable' });
});

// requestScriptSyntax is a thin mapping over the shared client; the verdict shape and the
// compile-only behavior are proven against the real route in apps/server/src/script-syntax.test.ts,
// and the component race semantics (stale responses, identity replacement) run in
// tests/e2e/script-syntax.spec.ts against a real browser.
describe('clampSelection', () => {
  test('keeps engine offsets inside the textarea value and orders them', () => {
    expect(clampSelection('abcd', 1, 3)).toEqual([1, 3]);
    expect(clampSelection('abcd', 3, 1)).toEqual([1, 3]); // never inverted
    expect(clampSelection('abcd', -5, 99)).toEqual([0, 4]);
    expect(clampSelection('', 0, 0)).toEqual([0, 0]);
  });
  test('works on UTF-16 units, like textarea selection offsets', () => {
    expect(clampSelection('あ😀い', 2, 4)).toEqual([2, 4]); // the emoji spans units 1..3
    expect(clampSelection('あ😀い', 4, 2)).toEqual([2, 4]);
  });
});

describe('toDomOffset', () => {
  const crlf = '//日本語😀\r\n\tvar x = ;'; // 19 UTF-16 units; the DOM value normalizes to 18

  test('drops one offset per CRLF before the position', () => {
    expect(toDomOffset(crlf, 18)).toBe(17); // the reported `;` moves left in the textarea
    expect(toDomOffset(crlf, 19)).toBe(18); // selection end, too
    expect(toDomOffset(crlf, 7)).toBe(7); // before the break: unchanged
    expect(toDomOffset('a\r\nb\r\nc', 5)).toBe(4);
  });

  test('keeps LF text and boundaries unchanged', () => {
    expect(toDomOffset('a\nb\nc', 3)).toBe(3);
    expect(toDomOffset(crlf, 0)).toBe(0);
    expect(toDomOffset(crlf, crlf.length)).toBe(18); // EOF: full normalized length
    expect(toDomOffset(crlf, 99)).toBe(18); // clamped like clampSelection
  });

  test('normalizes a lone CR as one DOM newline', () => {
    expect(toDomOffset('a\rb', 2)).toBe(2);
    expect(toDomOffset('a\rb', 3)).toBe(3);
  });
});
