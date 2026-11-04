/** Compile-only script syntax diagnostics for the Editor. The submitted text is never executed. */
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { ScriptPosition } from '@xtea/model';

/** Matches the largest script text the definition schema accepts (modelScriptSchema.text). */
export const SCRIPT_SYNTAX_MAX_TEXT = 2_000_000;
/**
 * JSON body ceiling for the diagnostic route. Every text the definition schema accepts must fit:
 * a worst-case body escapes each control character to 6 bytes (2,000,000 × 6 + overhead).
 */
export const SCRIPT_SYNTAX_BODY_LIMIT = 13 * 1024 * 1024;

type ScriptSyntaxDiagnostic = {
  /** Engine name + message, without the position (reported by the dedicated fields). */
  message: string;
  /** 1-based line number as reported by the engine, or null when the engine gave none. */
  line: number | null;
  /** 1-based code-point column inside the line as reported by the engine, or null. */
  column: number | null;
  /** UTF-16 offsets into the checked text for textarea selection; null without position. */
  selectionStart: number | null;
  selectionEnd: number | null;
};
export type ScriptSyntaxResult =
  | ({ status: 'valid' } & ScriptPosition)
  | ({ status: 'invalid' } & ScriptSyntaxDiagnostic)
  | ({ status: 'unsupported' } & ScriptSyntaxDiagnostic)
  | ({ status: 'web-only' } & ScriptSyntaxDiagnostic)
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
export const SCRIPT_SYNTAX_BUDGET_MS = 5000;
let active = 0,
  running = 0;
const waiters: { resolve: (admitted: boolean) => void; timer: ReturnType<typeof setTimeout> }[] =
  [];
async function reserveSyntaxWorker(): Promise<boolean> {
  if (active < 2) {
    active++;
    return true;
  }
  if (waiters.length >= 4) return false;
  return new Promise((resolve) => {
    const waiter = {
      resolve,
      timer: setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) {
          waiters.splice(index, 1);
          resolve(false);
        }
      }, SCRIPT_SYNTAX_BUDGET_MS),
    };
    waiters.push(waiter);
  });
}
function releaseSyntaxWorker() {
  const next = waiters.shift();
  if (next) {
    clearTimeout(next.timer);
    next.resolve(true);
  } else active--;
}
/** Read-only resource accounting; no script text, project data or parser control is exposed. */
export const scriptSyntaxActivity = () => ({ active, running });
export async function checkScriptSyntax(
  text: string,
  options: { budgetMs?: number; onStarted?: () => void } = {},
): Promise<ScriptSyntaxResult> {
  const unavailable = (message: string): ScriptSyntaxResult => ({ status: 'unavailable', message });
  if (text.length > SCRIPT_SYNTAX_MAX_TEXT || !(await reserveSyntaxWorker()))
    return unavailable('構文検査のリソース上限です。時間をおいてもう一度お試しください。');
  const source = import.meta.url.endsWith('.ts');
  let worker: Worker;
  try {
    const entry = new URL(
      source ? './application-script-syntax-worker.ts' : './script-syntax-worker.mjs',
      import.meta.url,
    );
    worker = source
      ? new Worker(
          `require(require('node:worker_threads').workerData.loader); require(require('node:worker_threads').workerData.entry);`,
          {
            eval: true,
            workerData: {
              text,
              loader: createRequire(import.meta.url).resolve('tsx/cjs'),
              entry: fileURLToPath(entry),
            },
            execArgv: [],
            resourceLimits: {
              maxOldGenerationSizeMb: 256,
              maxYoungGenerationSizeMb: 16,
              stackSizeMb: 2,
            },
          },
        )
      : new Worker(entry, {
          workerData: { text },
          execArgv: [],
          resourceLimits: {
            maxOldGenerationSizeMb: 256,
            maxYoungGenerationSizeMb: 16,
            stackSizeMb: 2,
          },
        });
  } catch {
    releaseSyntaxWorker();
    return unavailable('構文検査ワーカーを開始できませんでした。');
  }
  return new Promise((resolve) => {
    let settled = false,
      started = false;
    const finish = async (result: ScriptSyntaxResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        await worker.terminate();
      } catch {
        /* already exited */
      }
      releaseSyntaxWorker();
      if (started) running--;
      resolve(result);
    };
    const timeout = () =>
      void finish(unavailable('構文検査の時間上限を超えました。下書きは変更していません。'));
    let timer = setTimeout(timeout, SCRIPT_SYNTAX_BUDGET_MS); // Startup is bounded separately.

    worker.on('message', (message: { type: string; result?: ScriptSyntaxResult }) => {
      if (settled) return;
      if (message.type === 'started' && !started) {
        started = true;
        running++;
        clearTimeout(timer);
        timer = setTimeout(
          timeout,
          Math.max(
            1,
            Math.min(options.budgetMs ?? SCRIPT_SYNTAX_BUDGET_MS, SCRIPT_SYNTAX_BUDGET_MS),
          ),
        );
        try {
          options.onStarted?.();
        } catch {
          void finish(unavailable('構文検査の開始通知を処理できませんでした。'));
        }
      } else if (message.type === 'result' && message.result) void finish(message.result);
    });
    worker.on(
      'error',
      () => void finish(unavailable('構文検査ワーカーのリソース上限または異常終了です。')),
    );
    worker.on('exit', () => {
      if (!settled) void finish(unavailable('構文検査ワーカーが判定なしで終了しました。'));
    });
  });
}
