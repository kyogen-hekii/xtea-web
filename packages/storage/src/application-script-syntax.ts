/** Compile-only script syntax diagnostics for the Editor. The submitted text is never executed. */
import { getQuickJS, type QuickJSContext } from 'quickjs-emscripten';

/** Matches the largest script text the definition schema accepts (modelScriptSchema.text). */
export const SCRIPT_SYNTAX_MAX_TEXT = 2_000_000;
/**
 * JSON body ceiling for the diagnostic route. Every text the definition schema accepts must fit:
 * a worst-case body escapes each control character to 6 bytes (2,000,000 × 6 + overhead).
 */
export const SCRIPT_SYNTAX_BODY_LIMIT = 13 * 1024 * 1024;

export type ScriptSyntaxResult =
  | { status: 'valid' }
  | {
      status: 'invalid';
      /** Engine name + message, without the position (reported by the dedicated fields). */
      message: string;
      /** 1-based line number as reported by the engine, or null when the engine gave none. */
      line: number | null;
      /** 1-based code-point column inside the line as reported by the engine, or null. */
      column: number | null;
      /** UTF-16 offsets into the checked text for textarea selection; null without position. */
      selectionStart: number | null;
      selectionEnd: number | null;
    }
  /** The checker itself failed (host-side VM failure). Never reported as valid/ordinary error. */
  | { status: 'unavailable'; message: string };

/** ECMAScript line terminators; \r\n stays one break. QuickJS counts all of them as new lines. */
const LINE_TERMINATOR = /\r\n|[\n\r\u2028\u2029]/g;

function lineSpans(text: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  let start = 0;
  for (const match of text.matchAll(LINE_TERMINATOR)) {
    spans.push({ start, end: match.index });
    start = match.index + match[0].length;
  }
  spans.push({ start, end: text.length });
  return spans;
}

/**
 * Map an engine position to textarea selection offsets. QuickJS columns count code points
 * (a surrogate pair is one column), while textarea offsets are UTF-16 code units. The mapping
 * walks the target line's code points; it never searches for the offending token.
 */
export function syntaxSelection(
  text: string,
  line: number | null,
  column: number | null,
): { selectionStart: number; selectionEnd: number } | null {
  if (line === null || column === null || line < 1 || column < 1) return null;
  const spans = lineSpans(text);
  if (line > spans.length) return { selectionStart: text.length, selectionEnd: text.length };
  const span = spans[line - 1]!;
  const slice = text.slice(span.start, span.end);
  let offset = 0;
  let seen = 0;
  let targetLength = 0;
  for (const char of slice) {
    if (seen === column - 1) {
      targetLength = char.length;
      break;
    }
    seen++;
    offset += char.length;
  }
  if (seen < column - 1) offset = slice.length; // Position past the line end (EOF errors): caret.
  const selectionStart = span.start + offset;
  return { selectionStart, selectionEnd: selectionStart + targetLength };
}

/**
 * Compile the text in a fresh isolated VM and report syntax diagnostics. The compiled bytecode
 * handle is disposed without executing, no host functions are exposed, and the VM is disposed
 * afterwards: checking cannot run scripts, touch the database, or alter any state.
 */
export async function checkScriptSyntax(text: string): Promise<ScriptSyntaxResult> {
  let vm: QuickJSContext | undefined;
  try {
    const quickJS = await getQuickJS();
    vm = quickJS.newContext();
    vm.runtime.setMemoryLimit(64 * 1024 * 1024); // Larger than the runtime VMs: compiling is the whole job.
    vm.runtime.setMaxStackSize(256 * 1024); // Deep nesting ends as an ordinary engine syntax error.
    const deadline = Date.now() + 10_000; // Defense in depth; compilation does not run guest code.
    vm.runtime.setInterruptHandler(() => Date.now() > deadline);
    const result = vm.evalCode(text, 'script.js', { type: 'global', compileOnly: true });
    if (result.error) {
      const error = result.error;
      try {
        const dumped = vm.dump(error) as { name?: string; message?: string };
        // lineNumber/columnNumber are non-enumerable: vm.dump(error) hides them, getProp reads them.
        const lineHandle = vm.getProp(error, 'lineNumber');
        const columnHandle = vm.getProp(error, 'columnNumber');
        const rawLine = vm.dump(lineHandle);
        const rawColumn = vm.dump(columnHandle);
        lineHandle.dispose();
        columnHandle.dispose();
        const line =
          typeof rawLine === 'number' && Number.isInteger(rawLine) && rawLine > 0 ? rawLine : null;
        const column =
          typeof rawColumn === 'number' && Number.isInteger(rawColumn) && rawColumn > 0
            ? rawColumn
            : null;
        const selection = syntaxSelection(text, line, column);
        const message =
          [dumped.name, dumped.message].filter(Boolean).join(': ') || 'スクリプトの構文エラー';
        return {
          status: 'invalid',
          message,
          line,
          column,
          selectionStart: selection?.selectionStart ?? null,
          selectionEnd: selection?.selectionEnd ?? null,
        };
      } finally {
        error.dispose();
      }
    }
    // Compiled bytecode: disposed without executing.
    result.value!.dispose();
    return { status: 'valid' };
  } catch {
    // Host-side failures (out of memory, aborted WASM, …) are not syntax verdicts.
    return {
      status: 'unavailable',
      message: '構文検査を実行できませんでした。時間をおいてもう一度お試しください。',
    };
  } finally {
    vm?.dispose(); // Also disposes the runtime created for this check.
  }
}
