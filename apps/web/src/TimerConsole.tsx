import { useEffect, useRef } from 'react';
import type { ExecutionState } from '@xtea/model';
import { Notice } from './components';

/** The visible console is not the process log; timer ownership stays on the server. */
export function TimerConsole({
  state,
  busy,
  error,
  onStart,
  onExit,
  onReopen,
}: {
  state: ExecutionState;
  busy: boolean;
  error: string;
  onStart: () => void;
  onExit: () => void;
  onReopen: () => void;
}) {
  const console = state.console!;
  const output = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [console.lines, console.omitted]);
  const waiting = state.status === 'waiting' && state.pending?.dialog.kind === 'timerConsole';
  const finished = ['completed', 'failed', 'cancelled'].includes(state.status);
  return (
    <section aria-label="タイマー・コンソール" className="function-runtime">
      <h2>{console.title}</h2>
      <p className="muted">サーバーのタイムゾーン: {console.timeZone}</p>
      <p className="muted">
        実行後は終了を押してください。入力待ちが5分を超えると処理は中止されます。
      </p>
      {error && <Notice>{error}</Notice>}
      {state.error && <Notice>{state.error}</Notice>}
      <fieldset>
        <legend>実行条件</legend>
        <label>
          <input type="checkbox" checked disabled readOnly /> 今すぐ実行
        </label>
        <label>
          <input type="checkbox" disabled readOnly /> 繰り返す
        </label>
        <label>
          <input type="checkbox" disabled readOnly /> 休日も実行
        </label>
        <label>
          時刻 <input aria-label="コンソール時刻" value="" disabled readOnly />
        </label>
      </fieldset>
      <div
        ref={output}
        className="execution-log"
        role="log"
        aria-label="コンソール出力"
        tabIndex={0}
      >
        {console.omitted > 0 && <p>{console.omitted} lines omitted</p>}
        {console.lines.map((line, index) => (
          <p key={index}>{line}</p>
        ))}
      </div>
      {!finished ? (
        <div className="button-row">
          <button
            type="button"
            className="button primary"
            disabled={busy || !waiting || console.executed}
            onClick={onStart}
          >
            コンソール開始
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={busy || !waiting}
            onClick={onExit}
          >
            コンソール終了
          </button>
        </div>
      ) : (
        <>
          {state.status === 'completed' && <p role="status">コンソールを終了しました。</p>}
          <button type="button" className="button secondary" disabled={busy} onClick={onReopen}>
            新しいコンソールを開く
          </button>
        </>
      )}
    </section>
  );
}
