// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ExecutionState } from '@xtea/model';
import { TimerConsole } from './TimerConsole';

afterEach(cleanup);

test('RV-R02-D-01: switching sibling and restored frames resets conditions, while same-frame drafts stay editable', () => {
  const onStart = vi.fn();
  const makeState = (
    mode: 'schedule' | 'now' | 'console',
    stepId: string,
    generation = 1,
    executed = false,
  ): ExecutionState => ({
    id: 'one-owner',
    functionId: 'ordinary-parent',
    status: 'waiting',
    commits: 0,
    logs: [],
    console: {
      title: stepId,
      mode,
      timeZone: 'UTC',
      lines: [stepId + ' output'],
      omitted: 0,
      executed,
      ...(mode === 'schedule'
        ? {
            schedule: {
              time: generation === 1 ? '12:00' : '09:10',
              repeat: true,
              runNow: false,
              runOnOffDays: false,
              armed: false,
              generation,
              serverNow: 0,
            },
          }
        : {}),
    },
    pending: {
      stepId,
      dialog: {
        kind: 'timerConsole',
        title: stepId,
        message: '',
        options: [],
        fields: [],
        executed,
      },
    },
  });
  const screen = (state: ExecutionState) => (
    <TimerConsole
      state={state}
      busy={false}
      error=""
      onStart={onStart}
      onStop={() => {}}
      onStopAncestor={() => {}}
      onExit={() => {}}
      onEscape={() => {}}
      onReopen={() => {}}
    />
  );
  const view = render(screen(makeState('schedule', 'first')));
  const time = () => view.getByLabelText('コンソール時刻') as HTMLInputElement;
  const repeat = () => view.getByLabelText('繰り返す') as HTMLInputElement;
  const runNow = () => view.getByLabelText('今すぐ実行') as HTMLInputElement;
  const offDays = () => view.getByLabelText('休日も実行') as HTMLInputElement;
  fireEvent.change(time(), { target: { value: '16:45' } });
  fireEvent.click(repeat());
  fireEvent.click(offDays());
  view.rerender(screen(makeState('schedule', 'first-next-step')));
  expect(time().value).toBe('16:45');
  expect(repeat().checked).toBe(false);
  expect(offDays().checked).toBe(true);
  view.rerender(screen(makeState('schedule', 'second-scheduled', 2)));
  expect(time().value).toBe('09:10');
  expect(repeat().checked).toBe(true);
  expect(runNow().checked).toBe(false);
  expect(offDays().checked).toBe(false);
  view.rerender(screen(makeState('now', 'immediate')));
  expect(time().value).toBe('');
  expect(repeat().checked).toBe(false);
  expect(runNow().checked).toBe(true);
  expect(offDays().checked).toBe(false);
  expect([time(), repeat(), runNow(), offDays()].every((control) => control.disabled)).toBe(true);
  fireEvent.click(view.getByRole('button', { name: 'コンソール開始' }));
  expect(onStart).toHaveBeenCalledExactlyOnceWith(undefined);
  view.rerender(screen(makeState('now', 'immediate-finished', 1, true)));
  expect((view.getByRole('button', { name: 'コンソール開始' }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  view.rerender(screen(makeState('now', 'same-mode-sibling')));
  expect((view.getByRole('button', { name: 'コンソール開始' }) as HTMLButtonElement).disabled).toBe(
    false,
  );
  expect(view.getByRole('log').textContent).toContain('same-mode-sibling output');
  expect(view.getByRole('log').textContent).not.toContain('immediate-finished output');
  view.rerender(screen(makeState('console', 'other-immediate')));
  expect(time().value).toBe('');
  expect(runNow().checked).toBe(true);
  expect(repeat().checked).toBe(false);
  expect(offDays().checked).toBe(false);
  view.rerender(screen(makeState('schedule', 'restored-parent', 1)));
  expect(time().value).toBe('12:00');
  expect(runNow().checked).toBe(false);
  expect(repeat().checked).toBe(true);
  expect(offDays().checked).toBe(false);
});

test('R02 C4.6: Escape targets only the active timer console and ignores busy, repeat, IME and child-modal keys', () => {
  const escape = vi.fn();
  const ancestor = vi.fn();
  const state: ExecutionState = {
    id: 'run',
    functionId: 'work',
    status: 'waiting',
    suspendedTimers: [{ title: 'Parent', generation: 7 }],
    commits: 0,
    logs: [],
    console: {
      title: 'Work',
      mode: 'schedule',
      timeZone: 'UTC',
      lines: ['line'],
      omitted: 0,
      executed: false,
      schedule: {
        time: '12:00',
        repeat: true,
        runNow: false,
        runOnOffDays: false,
        armed: true,
        generation: 1,
        target: 10,
        serverNow: 0,
      },
    },
    pending: {
      stepId: 'step',
      dialog: {
        kind: 'timerConsole',
        title: 'Work',
        message: '',
        options: [],
        fields: [],
        executed: false,
      },
    },
  };
  const screen = (busy: boolean) => (
    <TimerConsole
      state={state}
      busy={busy}
      error=""
      onStart={() => {}}
      onStop={() => {}}
      onStopAncestor={ancestor}
      onExit={() => {}}
      onEscape={escape}
      onReopen={() => {}}
    />
  );
  const view = render(screen(false));
  const output = view.getByRole('log', { name: 'コンソール出力' });
  fireEvent.keyDown(output, { key: 'Escape', repeat: true });
  fireEvent.keyDown(output, { key: 'Escape', isComposing: true });
  fireEvent.keyDown(output, { key: 'Escape', ctrlKey: true });
  expect(escape).not.toHaveBeenCalled();
  view.rerender(screen(true));
  fireEvent.keyDown(output, { key: 'Escape' });
  expect(escape).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: '親の予約を停止: Parent' }));
  expect(ancestor).toHaveBeenCalledExactlyOnceWith(7);
  view.rerender(screen(false));
  const child = document.createElement('dialog');
  child.setAttribute('open', '');
  document.body.appendChild(child);
  try {
    fireEvent.keyDown(output, { key: 'Escape' });
    expect(escape).not.toHaveBeenCalled();
  } finally {
    child.remove();
  }
  fireEvent.keyDown(output, { key: 'Escape' });
  expect(escape).toHaveBeenCalledOnce();
});
