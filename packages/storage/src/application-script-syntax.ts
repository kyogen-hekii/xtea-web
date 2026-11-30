/** Compile-only script syntax diagnostics for the Editor. The submitted text is never executed. */
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  checkRetainedScope,
  parseNativeScript,
  retainedScopeMessage,
  RetainedScopeError,
  retainedScriptBindings,
  scriptPosition,
  type ScriptPosition,
} from '@xtea/model';
import type { QuickJSContext, QuickJSWASMModule } from 'quickjs-emscripten';
import { parse, tokenizer, tokTypes } from 'acorn';
import { terminalHostError } from './errors';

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
  /** 1-based source line, or null when no position was available. */
  line: number | null;
  /** 1-based code-point column in that source line, or null. */
  column: number | null;
  /** UTF-16 offsets into the checked text for textarea selection; null without position. */
  selectionStart: number | null;
  selectionEnd: number | null;
};
export type ScriptSyntaxResult =
  | ({ status: 'valid'; directive?: ScriptPosition } & ScriptPosition)
  | ({ status: 'invalid' } & ScriptSyntaxDiagnostic)
  | ({ status: 'unsupported' } & ScriptSyntaxDiagnostic)
  | ({ status: 'web-only'; directive?: ScriptPosition } & ScriptSyntaxDiagnostic)
  /** The checker itself failed (host-side VM failure). Never reported as valid/ordinary error. */
  | { status: 'unavailable'; message: string };

/** ECMAScript line terminators; \r\n stays one break. */
const LINE_TERMINATOR = /\r\n|[\n\r\u2028\u2029]/g;
// QuickJS reports positions counting LF (including CRLF), but not lone CR,
// LS or PS as line breaks. Project with its convention before showing source positions.
const QUICKJS_LINE_TERMINATOR = /\r?\n/g;
const OTHER_LINE_TERMINATOR = /\r(?!\n)|[\u2028\u2029]/;

function lineSpans(text: string, terminator: RegExp): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  let start = 0;
  for (const match of text.matchAll(terminator)) {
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
  terminator = LINE_TERMINATOR,
): { selectionStart: number; selectionEnd: number } | null {
  if (line === null || column === null || line < 1 || column < 1) return null;
  const spans = lineSpans(text, terminator);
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

/** Timer ticks retain var/function bindings but give lexical declarations a
 * fresh eval scope. Keep one preparation function for admission and execution. */
export const xf000TimerProgram = (source: string) =>
  retainedScriptBindings(source, { preserveStrict: true });

type NativeLowering = Extract<ReturnType<typeof parseNativeScript>, { status: 'valid' }>['lowered'];
// Admission and execution share grammar evidence, never a VM or guest handle.
// Keep at most 256 small entries, including invalid verdicts. Lowering ranges
// can cost more memory than the input itself; don't retain large ones.
const nativeCache = new Map<string, ReturnType<typeof parseNativeScript>>();
export function prepareNativeScript(text: string) {
  const cached = nativeCache.get(text);
  if (cached) return cached;
  const native = parseNativeScript(text, true);
  if (text.length <= 8192) {
    if (nativeCache.size >= 256) nativeCache.delete(nativeCache.keys().next().value!);
    nativeCache.set(text, native);
  }
  return native;
}

export function compatibleScriptProgram(text: string, label = 'Script') {
  // No grammar or bridge allocation for ordinary per-row business rules. A
  // false positive costs one bounded, cached parser pass, not another VM eval.
  if (
    !text.includes('function') &&
    !text.includes('yield') &&
    !(text.includes('for') && text.includes('each')) &&
    !(text.includes('catch') && text.includes('if')) &&
    !(text.includes('new') && text.includes('{')) &&
    !text.includes('\\')
  )
    return undefined;
  const native = prepareNativeScript(text);
  const prepared = native.status === 'valid' ? (native.unlowered ?? native.lowered) : undefined;
  if (prepared && 'line' in prepared)
    throw terminalHostError(
      new Error(
        `${label} ${prepared.line}:${prepared.column}: D16(a): Web未対応のNashorn構文: yield statement at script scope`,
      ),
    );
  return prepared;
}

export function compatibleScript(text: string) {
  return compatibleScriptProgram(text)?.text ?? text;
}

export function compileScriptSyntax(
  text: string,
  quickJS: QuickJSWASMModule,
  directiveBefore?: number,
  timer = false,
  scope?: 'start' | 'report',
): ScriptSyntaxResult {
  let vm: QuickJSContext | undefined;
  let lowered: NativeLowering;
  try {
    const native = prepareNativeScript(text);
    if (native.status === 'valid' && native.unlowered)
      return {
        status: 'unsupported',
        message: '原版Nashornの構文は有効ですが、Webランタイムでは実行できません。',
        ...native.unlowered,
      };
    lowered = native.status === 'valid' ? native.lowered : undefined;
    const source = lowered?.text ?? text;
    if (scope) checkRetainedScope(source, scope === 'start');
    if (scope === 'report')
      return { status: 'valid', line: 1, column: 1, selectionStart: 0, selectionEnd: 0 };
    vm = quickJS.newContext();
    vm.runtime.setMemoryLimit(64 * 1024 * 1024);
    vm.runtime.setMaxStackSize(256 * 1024);
    const result = vm.evalCode(source, 'script.js', { type: 'global', compileOnly: true });
    if (result.error) {
      const error = result.error;
      try {
        const dumped = vm.dump(error) as { name?: string; message?: string };
        if (dumped.name !== 'SyntaxError')
          return {
            status: 'unavailable',
            message: 'Webコンパイラの制限により構文検査を完了できませんでした。',
          };
        const lineHandle = vm.getProp(error, 'lineNumber'),
          columnHandle = vm.getProp(error, 'columnNumber');
        const rawLine = vm.dump(lineHandle),
          rawColumn = vm.dump(columnHandle);
        lineHandle.dispose();
        columnHandle.dispose();
        const line =
          typeof rawLine === 'number' && Number.isInteger(rawLine) && rawLine > 0 ? rawLine : null;
        const column =
          typeof rawColumn === 'number' && Number.isInteger(rawColumn) && rawColumn > 0
            ? rawColumn
            : null;
        const selection = syntaxSelection(text, line, column, QUICKJS_LINE_TERMINATOR);
        const webPosition =
          selection && line !== null && column !== null
            ? OTHER_LINE_TERMINATOR.test(text)
              ? scriptPosition(text, selection.selectionStart, selection.selectionEnd)
              : { line, column, ...selection }
            : undefined;
        const message =
          [dumped.name, dumped.message].filter(Boolean).join(': ') || 'スクリプトの構文エラー';
        if (native.status === 'invalid')
          return {
            status: 'invalid',
            message,
            ...(webPosition ?? native.position),
          };
        return {
          status: 'unsupported',
          message: '原版Nashornの構文は有効ですが、Webランタイムでは実行できません: ' + message,
          ...(native.extensions[0]?.position ?? webPosition ?? scriptPosition(text, 0)),
        };
      } finally {
        error.dispose();
      }
    }
    result.value!.dispose();
    if (timer) {
      let lowered: ReturnType<typeof xf000TimerProgram>;
      try {
        lowered = xf000TimerProgram(source);
      } catch (error) {
        if (error instanceof SyntaxError && 'pos' in error && typeof error.pos === 'number') {
          return {
            status: 'unsupported',
            message: `タイマーの構文はWeb実行未対応です: ${error.message}`,
            ...scriptPosition(text, error.pos),
          };
        }
        throw error;
      }
      const compiled = vm.evalCode(lowered.text, 'timer script', {
        type: 'global',
        compileOnly: true,
      });
      if (compiled.error) {
        try {
          const error = vm.dump(compiled.error) as { name?: string; message?: string };
          // This is generated text, not a saved-rule position. Never present
          // its line/column as a location in the original source.
          const message = `タイマー用に構成した起動プログラムをコンパイルできません: ${error.message ?? ''}`;
          return error.name === 'SyntaxError'
            ? {
                status: 'invalid',
                message,
                line: null,
                column: null,
                selectionStart: null,
                selectionEnd: null,
              }
            : { status: 'unavailable', message };
        } finally {
          compiled.error.dispose();
        }
      }
      compiled.value.dispose();
    }
    let directive: ScriptPosition | undefined;
    if (directiveBefore !== undefined) {
      const options = { ecmaVersion: 'latest', sourceType: 'script' } as const;
      const first = tokenizer(source, options).getToken();
      if (first.type === tokTypes.string && first.start < directiveBefore) {
        const node = parse(source, options).body[0];
        if (node?.type === 'ExpressionStatement' && 'directive' in node)
          directive = scriptPosition(text, node.start);
      }
    }
    const metadata = directive ? { directive } : {};
    return native.status === 'valid'
      ? { status: 'valid', ...native.position, ...metadata }
      : {
          status: 'web-only',
          message:
            'Webの構文は有効です。原版Nashornとの互換性に注意してください: ' + native.message,
          ...native.position,
          ...metadata,
        };
  } catch (error) {
    if (error instanceof RetainedScopeError)
      return {
        status: 'unsupported',
        message: retainedScopeMessage(error.form),
        ...scriptPosition(text, lowered?.originalOffset(error.offset) ?? error.offset),
      };
    return {
      status: 'unavailable',
      message: '構文検査を実行できませんでした。時間をおいてもう一度お試しください。',
    };
  } finally {
    vm?.dispose();
  }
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
async function reserveSyntaxWorker(waitMs: number): Promise<boolean> {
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
      }, waitMs),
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
  options: {
    budgetMs?: number;
    totalBudgetMs?: number;
    directiveBefore?: number;
    timer?: boolean;
    scope?: 'start' | 'report';
    onStarted?: () => void;
  } = {},
): Promise<ScriptSyntaxResult> {
  const unavailable = (message: string): ScriptSyntaxResult => ({ status: 'unavailable', message });
  const total =
    options.totalBudgetMs === undefined
      ? Infinity
      : Math.min(options.totalBudgetMs, SCRIPT_SYNTAX_BUDGET_MS);
  const deadline = performance.now() + total;
  const remaining = () => Math.max(0, deadline - performance.now());
  const refused = () =>
    unavailable('構文検査のリソース上限です。時間をおいてもう一度お試しください。');
  if (
    text.length > SCRIPT_SYNTAX_MAX_TEXT ||
    total <= 0 ||
    !(await reserveSyntaxWorker(Math.min(total, SCRIPT_SYNTAX_BUDGET_MS)))
  )
    return refused();
  if (remaining() === 0) {
    releaseSyntaxWorker();
    return refused();
  }
  const input = {
    text,
    directiveBefore: options.directiveBefore,
    timer: options.timer,
    scope: options.scope,
  };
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
              ...input,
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
          workerData: input,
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
    // Startup is bounded separately for Editor checks, within the document's
    // shared wall-clock cap for an inspected plan.
    let timer = setTimeout(timeout, Math.min(SCRIPT_SYNTAX_BUDGET_MS, remaining()));

    worker.on('message', (message: { type: string; result?: ScriptSyntaxResult }) => {
      if (settled) return;
      if (remaining() === 0) {
        timeout();
        return;
      }
      if (message.type === 'started' && !started) {
        started = true;
        running++;
        clearTimeout(timer);
        timer = setTimeout(
          timeout,
          Math.min(
            remaining(),
            Math.max(
              1,
              Math.min(options.budgetMs ?? SCRIPT_SYNTAX_BUDGET_MS, SCRIPT_SYNTAX_BUDGET_MS),
            ),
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
