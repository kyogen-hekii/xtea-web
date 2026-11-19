/** Fixed worker entry. Submitted text is data and is only parsed/compiled, never evaluated. */
import { parentPort, workerData } from 'node:worker_threads';
import { getQuickJS } from 'quickjs-emscripten';
import { compileScriptSyntax } from './application-script-syntax';

if (parentPort) {
  parentPort.postMessage({ type: 'started' });
  void getQuickJS().then((quickJS) => {
    const { text, directiveBefore, timer, scope } = workerData as {
      text: string;
      directiveBefore?: number;
      timer?: boolean;
      scope?: 'start' | 'report';
    };
    const result = compileScriptSyntax(text, quickJS, directiveBefore, timer, scope);
    parentPort!.postMessage({ type: 'result', result });
  });
}
