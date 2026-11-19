/** Fixed worker entry. Submitted text is data and is only parsed/compiled, never evaluated. */
import { parentPort, workerData } from 'node:worker_threads';
import { getQuickJS, type QuickJSContext, type QuickJSHandle } from 'quickjs-emscripten';
import { primitiveGuestString } from './application-offer-projection';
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
        // The compiler created this error in a fresh realm; user text was not evaluated.
        const property = <T>(key: string, extract: (handle: QuickJSHandle) => T) => {
          const handle = vm!.getProp(error, key);
          try {
            return extract(handle);
          } finally {
            handle.dispose();
          }
        };
        const textProperty = (key: string) =>
          property(key, (handle) =>
            vm!.typeof(handle) === 'string' ? primitiveGuestString(vm!, handle) : undefined,
          );
        const numberProperty = (key: string) =>
          property(key, (handle) =>
            vm!.typeof(handle) === 'number' ? vm!.getNumber(handle) : undefined,
          );
        const name = textProperty('name');
        if (name !== 'SyntaxError')
          return {
            status: 'unavailable',
            message: 'Webコンパイラの制限により構文検査を完了できませんでした。',
          };
        const rawLine = numberProperty('lineNumber'),
          rawColumn = numberProperty('columnNumber');
        const line =
          typeof rawLine === 'number' && Number.isInteger(rawLine) && rawLine > 0 ? rawLine : null;
        const column =
          typeof rawColumn === 'number' && Number.isInteger(rawColumn) && rawColumn > 0
            ? rawColumn
            : null;
        const selection = syntaxSelection(text, line, column);
        const message =
          [name, textProperty('message')].filter(Boolean).join(': ') || 'スクリプトの構文エラー';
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
