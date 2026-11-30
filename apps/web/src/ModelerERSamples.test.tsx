// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';
import { ERSlideControls } from './ModelerERSamples';

function Player() {
  const [frame, setFrame] = useState<number>();
  return <ERSlideControls last={3} frame={frame} onFrame={setFrame} playable />;
}

test('play, step backward, stop, and unmount never leave a stale advance', () => {
  vi.useFakeTimers();
  try {
    const view = render(<Player />);
    const frame = screen.getByLabelText('現在のERスライド');
    fireEvent.click(screen.getByRole('button', { name: 'スライドを再生' }));
    expect(frame.textContent).toBe('0 / 3');
    act(() => vi.advanceTimersByTime(1200));
    expect(frame.textContent).toBe('1 / 3');
    fireEvent.click(screen.getByRole('button', { name: '前のスライド' }));
    act(() => vi.advanceTimersByTime(2400));
    expect(frame.textContent).toBe('0 / 3');
    fireEvent.click(screen.getByRole('button', { name: 'スライドを再生' }));
    fireEvent.click(screen.getByRole('button', { name: 'スライドを停止' }));
    act(() => vi.advanceTimersByTime(2400));
    expect(frame.textContent).toBe('停止中');
    fireEvent.click(screen.getByRole('button', { name: 'スライドを再生' }));
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});
