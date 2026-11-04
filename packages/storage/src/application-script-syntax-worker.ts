/** Fixed worker entry. Submitted text is data and is only parsed/compiled, never evaluated. */
import { parentPort, workerData } from 'node:worker_threads';
import { getQuickJS, type QuickJSContext } from 'quickjs-emscripten';
import { parseNativeScript, scriptPosition } from '@xtea/model';
import { syntaxSelection, type ScriptSyntaxResult } from './application-script-syntax';

async function compile(text: string): Promise<ScriptSyntaxResult> {
  let vm: QuickJSContext | undefined;
  try {
    const native = parseNativeScript(text);
    const quickJS = await getQuickJS();
    vm = quickJS.newContext();
    vm.runtime.setMemoryLimit(64 * 1024 * 1024);
    vm.runtime.setMaxStackSize(256 * 1024);
    const result = vm.evalCode(text, 'script.js', { type: 'global', compileOnly: true });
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
        const selection = syntaxSelection(text, line, column);
        const message =
          [dumped.name, dumped.message].filter(Boolean).join(': ') || 'スクリプトの構文エラー';
        if (native.status === 'invalid')
          return {
            status: 'invalid',
            message,
            ...(selection && line !== null && column !== null
              ? { line, column, ...selection }
              : native.position),
          };
        return {
          status: 'unsupported',
          message: '原版Nashornの構文は有効ですが、Webランタイムでは実行できません: ' + message,
          ...(native.extensions[0]?.position ??
            (selection && line !== null && column !== null
              ? { line, column, ...selection }
              : scriptPosition(text, 0))),
        };
      } finally {
        error.dispose();
      }
    }
    result.value!.dispose();
    return native.status === 'valid'
      ? { status: 'valid', ...native.position }
      : {
          status: 'web-only',
          message:
            'Webの構文は有効です。原版Nashornとの互換性に注意してください: ' + native.message,
          ...native.position,
        };
  } catch {
    return {
      status: 'unavailable',
      message: '構文検査を実行できませんでした。時間をおいてもう一度お試しください。',
    };
  } finally {
    vm?.dispose();
  }
}

if (parentPort) {
  parentPort.postMessage({ type: 'started' });
  void compile((workerData as { text: string }).text).then((result) =>
    parentPort!.postMessage({ type: 'result', result }),
  );
}
