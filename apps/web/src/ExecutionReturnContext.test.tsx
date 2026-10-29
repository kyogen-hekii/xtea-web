// @vitest-environment jsdom
import { StrictMode, type ReactNode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { useExecutionRecoveryOwner, useExecutionStartGuard } from './ExecutionReturnContext';

afterEach(() => cleanup());

test('StrictMode cleanup replay does not detach a still-mounted recovery owner', async () => {
  const guard = renderHook(() => useExecutionStartGuard());
  const child = renderHook(() => useExecutionRecoveryOwner(guard.result.current), {
    wrapper: ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>,
  });
  const owner = child.result.current;
  act(() => {
    expect(guard.result.current.begin(owner)).toBe(true);
    guard.result.current.uncertain(owner);
  });
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  expect(guard.result.current.phase).toBe('uncertain');
  expect(guard.result.current.owner).toBe(owner);
  expect(guard.result.current.detached).toBeUndefined();
});

test('a departed recovery owner detaches without clearing uncertainty', async () => {
  const guard = renderHook(() => useExecutionStartGuard());
  const child = renderHook(() => useExecutionRecoveryOwner(guard.result.current));
  const owner = child.result.current;
  act(() => {
    expect(guard.result.current.begin(owner)).toBe(true);
    guard.result.current.uncertain(owner);
  });
  child.unmount();
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  expect(guard.result.current.phase).toBe('uncertain');
  expect(guard.result.current.owner).toBe(owner);
  expect(guard.result.current.detached).toBe(true);
  act(() => guard.result.current.acknowledge({}));
  expect(guard.result.current.phase).toBe('uncertain');
  act(() => guard.result.current.acknowledge(owner));
  expect(guard.result.current.phase).toBe('idle');
});

test('changing a mounted owner to a different guard detaches only its previous reservation', async () => {
  const first = renderHook(() => useExecutionStartGuard());
  const second = renderHook(() => useExecutionStartGuard());
  const child = renderHook(({ guard }) => useExecutionRecoveryOwner(guard), {
    initialProps: { guard: first.result.current },
  });
  const owner = child.result.current;
  act(() => {
    expect(first.result.current.begin(owner)).toBe(true);
    first.result.current.uncertain(owner);
  });
  child.rerender({ guard: second.result.current });
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  expect(first.result.current.phase).toBe('uncertain');
  expect(first.result.current.owner).toBe(owner);
  expect(first.result.current.detached).toBe(true);
  expect(second.result.current.phase).toBe('idle');
});

test('acknowledgement is owner-bound and cannot unlock a newer marker', () => {
  const guard = renderHook(() => useExecutionStartGuard());
  const owner = {};
  let marker = 'old';
  let calls = 0;
  act(() => {
    expect(guard.result.current.begin(owner)).toBe(true);
    guard.result.current.uncertain(owner, () => {
      calls++;
      if (marker !== 'old') return false;
      marker = '';
      return true;
    });
  });
  marker = 'new';
  act(() => guard.result.current.acknowledge({}));
  expect(calls).toBe(0);
  act(() => guard.result.current.acknowledge(owner));
  expect(guard.result.current.phase).toBe('uncertain');
  expect(marker).toBe('new');
  marker = 'old';
  act(() => guard.result.current.acknowledge(owner));
  expect(guard.result.current.phase).toBe('idle');
  expect(marker).toBe('');
  act(() => guard.result.current.acknowledge(owner));
  expect(calls).toBe(2);
});

test('late cleanup of an old recovery owner cannot detach or clear a new reservation', async () => {
  const guard = renderHook(() => useExecutionStartGuard());
  const child = renderHook(() => useExecutionRecoveryOwner(guard.result.current));
  const previous = child.result.current;
  const next = {};
  act(() => {
    expect(guard.result.current.begin(previous)).toBe(true);
    guard.result.current.uncertain(previous);
  });
  child.unmount();
  act(() => {
    guard.result.current.acknowledge(previous);
    expect(guard.result.current.begin(next)).toBe(true);
    guard.result.current.acknowledge(next); // Pending outcomes cannot be acknowledged.
  });
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  expect(guard.result.current.phase).toBe('pending');
  expect(guard.result.current.owner).toBe(next);
  expect(guard.result.current.detached).toBeUndefined();
  act(() => guard.result.current.uncertain(next));
  expect(guard.result.current.phase).toBe('uncertain');
});
