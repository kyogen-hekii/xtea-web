import { api, readResponse } from './api';

/** Verdict of one compile-only syntax check, as displayed by ScriptSyntaxCheck. */
export type ScriptSyntaxVerdict =
  | { kind: 'valid' }
  | {
      kind: 'invalid' | 'unsupported' | 'web-only';
      message: string;
      /** 1-based engine position; null when the engine reported none. */
      line: number | null;
      /** 1-based code-point column inside the line (surrogate pairs count once). */
      column: number | null;
      /** UTF-16 offsets for textarea selection; null without a position. */
      selectionStart: number | null;
      selectionEnd: number | null;
    }
  | { kind: 'unavailable'; message: string };

type ScriptSyntaxResponse =
  | { ok: true }
  | {
      ok: boolean;
      classification: 'invalid' | 'unsupported' | 'web-only';
      message: string;
      line: number | null;
      column: number | null;
      selectionStart: number | null;
      selectionEnd: number | null;
    };

/** Checks the given text on the server. Compile-only: the text is never executed. */
export async function requestScriptSyntax(text: string): Promise<ScriptSyntaxVerdict> {
  const response = (await readResponse(
    await api.api['script-syntax'].$post({ json: { text } }),
  )) as ScriptSyntaxResponse;
  if (!('classification' in response))
    return response.ok === true
      ? { kind: 'valid' }
      : { kind: 'unavailable', message: '構文検査の判定を確認できません。' };
  if (
    !['invalid', 'unsupported', 'web-only'].includes(response.classification) ||
    response.ok !== (response.classification === 'web-only')
  )
    return {
      kind: 'unavailable',
      message: '構文検査の判定を確認できません。下書きは変更していません。',
    };
  return {
    kind: response.classification,
    message: response.message,
    line: response.line,
    column: response.column,
    selectionStart: response.selectionStart,
    selectionEnd: response.selectionEnd,
  };
}

/** Clamps engine offsets to the textarea's current value before focusing. */
export function clampSelection(text: string, start: number, end: number): [number, number] {
  const from = Math.min(Math.max(start, 0), text.length);
  const to = Math.min(Math.max(end, 0), text.length);
  return [Math.min(from, to), Math.max(from, to)];
}

/**
 * Converts an offset in the checked text to the textarea DOM coordinate. A textarea value
 * normalizes CRLF and lone CR to LF (HTML raw-value newline normalization), so positions
 * reported against the original text shift by every dropped carriage return before them.
 */
export function toDomOffset(text: string, offset: number): number {
  const end = Math.min(Math.max(offset, 0), text.length);
  let domOffset = 0;
  for (let index = 0; index < end; index++) {
    domOffset++;
    if (text[index] === '\r' && text[index + 1] === '\n') index++; // \r\n keeps one DOM newline
  }
  return domOffset;
}
