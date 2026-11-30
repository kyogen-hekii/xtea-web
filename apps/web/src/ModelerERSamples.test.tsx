// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';
import { newDocument, erSlideLayout } from '@xtea/model';
import { ERSlideControls } from './ModelerERSamples';

test('slide layout reserves tallest sample across frames and moves only lower original rows', () => {
  const document = newDocument('design', 'slides', 'Slides');
  const box = (table: string, y: number) => ({
    table,
    x: 0,
    y,
    visible: true,
    instance: '',
    attributes: {},
  });
  const nodes = [box('C', 80), box('A', 10), box('B', 10)];
  for (const node of nodes)
    document.tables.push({ id: node.table } as (typeof document.tables)[number]);
  const diagram = {
    id: 'S',
    name: 'Slides',
    attributes: {},
    nodes: [
      nodes[0]!,
      {
        ...nodes[1]!,
        samples: [
          { sortKey: '1', text: 'short' },
          { sortKey: '2', text: 'one#EOL#two' },
        ],
      },
      nodes[2]!,
    ],
    relations: [],
  };
  const snapshot = JSON.stringify(diagram);
  expect(erSlideLayout(document, diagram, 1).get('A')).toEqual({
    y: 10,
    sampleHeight: 48,
    text: 'short',
  });
  expect(erSlideLayout(document, diagram, 2).get('A')?.text).toBe('one\ntwo');
  expect(erSlideLayout(document, diagram, 0).get('B')?.y).toBe(10);
  expect(erSlideLayout(document, diagram, 0).get('C')?.y).toBe(128);
  expect(JSON.stringify(diagram)).toBe(snapshot);
});

function Player({ navigation = 0 }: { navigation?: number }) {
  const [frame, setFrame] = useState<number>();
  return (
    <ERSlideControls last={3} frame={frame} onFrame={setFrame} playable navigation={navigation} />
  );
}

test('manual slide keys cancel pending auto-advance and boundary buttons keep focus', () => {
  vi.useFakeTimers();
  try {
    const view = render(<Player />);
    const play = screen.getByRole('button', { name: 'スライドを再生' });
    const next = screen.getByRole('button', { name: '次のスライド' });
    const frame = screen.getByLabelText('現在のERスライド');
    fireEvent.click(play);
    view.rerender(<Player navigation={1} />);
    act(() => vi.advanceTimersByTime(2400));
    expect(frame.textContent).toBe('0 / 3');
    next.focus();
    for (let n = 0; n < 4; n++) fireEvent.click(next);
    expect(frame.textContent).toBe('3 / 3');
    expect(next.getAttribute('aria-disabled')).toBe('true');
    expect(window.document.activeElement).toBe(next);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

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
