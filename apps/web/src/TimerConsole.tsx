import { useEffect, useRef, useState } from 'react';
import type { ExecutionState } from '@xtea/model';
import { Notice } from './components';
import { ExecutionMessage } from './ExecutionMessage';
import { acceptsRuntimeKey } from './runtime-controls';

type TimerInput = Pick<
  NonNullable<NonNullable<ExecutionState['console']>['schedule']>,
  'time' | 'repeat' | 'runNow' | 'runOnOffDays'
>;

/** The visible console is not the process log; timer ownership stays on the server. */
export function TimerConsole({
  state,
  busy,
  error,
  onStart,
  onStop,
  onStopAncestor,
  onExit,
  onEscape,
  onReopen,
}: {
  state: ExecutionState;
  busy: boolean;
  error: string;
  onStart: (input?: TimerInput) => void;
  onStop: () => void;
  onStopAncestor: (generation: number) => void;
  onExit: () => void;
  onEscape: () => void;
  onReopen: () => void;
}) {
  const console = state.console!;
  const schedule = console.schedule;
  const [time, setTime] = useState(schedule?.time ?? '');
  const [repeat, setRepeat] = useState(schedule?.repeat ?? false);
  const [runNow, setRunNow] = useState(schedule?.runNow ?? true);
  const [runOnOffDays, setRunOnOffDays] = useState(schedule?.runOnOffDays ?? false);
  useEffect(() => {
    setTime(schedule?.time ?? '');
    setRepeat(schedule?.repeat ?? false);
    setRunNow(schedule?.runNow ?? true);
    setRunOnOffDays(schedule?.runOnOffDays ?? false);
  }, [state.id, console.mode, schedule?.generation]);
  const output = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [console.lines, console.omitted]);
  const waiting = state.status === 'waiting' && state.pending?.dialog.kind === 'timerConsole';
  const finished = ['completed', 'failed', 'cancelled'].includes(state.status);
  return (
    <section
      aria-label="タイマー・コンソール"
      className="function-runtime"
      onKeyDown={(event) => {
        if (
          event.key !== 'Escape' ||
          !waiting ||
          busy ||
          event.defaultPrevented ||
          event.ctrlKey ||
          event.altKey ||
          event.metaKey ||
          event.shiftKey ||
          !acceptsRuntimeKey(event)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        onEscape();
      }}
    >
      <h2>{console.title}</h2>
      <p className="muted">サーバーのタイムゾーン: {console.timeZone}</p>
      <p className="muted">
        このタブを開いたままにしてください。予約中はタブが接続を維持します。入力待ちや接続の途絶が5分を超えると処理は中止されます。
      </p>
      {error && <Notice>{error}</Notice>}
      {state.error && <Notice>{state.error}</Notice>}
      {state.pending?.dialog.kind === 'timerConsole' &&
        state.pending.dialog.messageSeverity === 'error' && (
          <ExecutionMessage dialog={state.pending.dialog} />
        )}
      <fieldset>
        <legend>実行条件</legend>
        <label>
          <input
            type="checkbox"
            checked={runNow}
            disabled={!schedule || schedule.armed || busy}
            onChange={(event) => setRunNow(event.target.checked)}
          />{' '}
          今すぐ実行
        </label>
        <label>
          <input
            type="checkbox"
            checked={repeat}
            disabled={!schedule || schedule.armed || runNow || busy}
            onChange={(event) => setRepeat(event.target.checked)}
          />{' '}
          繰り返す
        </label>
        <label>
          <input
            type="checkbox"
            checked={runOnOffDays}
            disabled={!schedule || schedule.armed || runNow || busy}
            onChange={(event) => setRunOnOffDays(event.target.checked)}
          />{' '}
          休日も実行
        </label>
        <label>
          時刻{' '}
          <input
            aria-label="コンソール時刻"
            value={time}
            disabled={!schedule || schedule.armed || runNow || busy}
            onChange={(event) => setTime(event.target.value)}
          />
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
      {!!console.processOmitted && (
        <p className="muted">process log: {console.processOmitted} lines omitted</p>
      )}
      {!finished ? (
        <div className="button-row">
          <button
            type="button"
            className="button primary"
            disabled={
              busy ||
              !waiting ||
              (schedule
                ? schedule.armed || (schedule.runNow && console.executed)
                : console.executed)
            }
            onClick={() => onStart(schedule ? { time, repeat, runNow, runOnOffDays } : undefined)}
          >
            コンソール開始
          </button>
          {schedule && (
            <button
              type="button"
              className="button secondary"
              disabled={!schedule.armed}
              onClick={onStop}
            >
              タイマー停止
            </button>
          )}
          {state.suspendedTimers?.map((timer) => (
            <button
              type="button"
              className="button secondary"
              key={timer.generation}
              onClick={() => onStopAncestor(timer.generation)}
            >
              親の予約を停止: {timer.title}
            </button>
          ))}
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
