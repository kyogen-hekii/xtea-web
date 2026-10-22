// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});
const pending = () => document.documentElement.dataset.xteaPending;

test('the boot hold is published at module evaluation and releases once', async () => {
  const { releaseBoot, holdActivity } = await import('./activity');
  expect(pending()).toBe('1');
  const release = holdActivity();
  expect(pending()).toBe('2');
  releaseBoot();
  releaseBoot();
  expect(pending()).toBe('1');
  release();
  release();
  expect(pending()).toBe('0');
});

test('a scheduled debounce stays pending through its callback, and cancellation releases it', async () => {
  vi.useFakeTimers();
  const { releaseBoot, activityTimeout, holdActivity } = await import('./activity');
  releaseBoot();
  let started: (() => void) | undefined;
  activityTimeout(() => {
    // Work started by the callback is counted before the timer releases.
    started = holdActivity();
    expect(pending()).toBe('2');
  }, 180);
  expect(pending()).toBe('1');
  vi.advanceTimersByTime(179);
  expect(started).toBeUndefined();
  vi.advanceTimersByTime(1);
  expect(pending()).toBe('1');
  started!();
  expect(pending()).toBe('0');
  const callback = vi.fn();
  const cancel = activityTimeout(callback, 50);
  expect(pending()).toBe('1');
  cancel();
  cancel();
  expect(pending()).toBe('0');
  vi.advanceTimersByTime(100);
  expect(callback).not.toHaveBeenCalled();
  expect(pending()).toBe('0');
});

test('a deferred frame stays pending through its callback, and cancellation releases it', async () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames[id - 1] = () => undefined;
  });
  const { releaseBoot, activityFrame } = await import('./activity');
  releaseBoot();
  const callback = vi.fn(() => expect(pending()).toBe('1'));
  activityFrame(callback);
  expect(pending()).toBe('1');
  frames[0]!(16);
  expect(callback).toHaveBeenCalledWith(16);
  expect(pending()).toBe('0');
  const cancelled = vi.fn();
  const cancel = activityFrame(cancelled);
  expect(pending()).toBe('1');
  cancel();
  cancel();
  expect(pending()).toBe('0');
  frames[1]!(32);
  expect(cancelled).not.toHaveBeenCalled();
});

test('a tracked request stays pending until its body arrives, without consuming the caller body', async () => {
  let finish!: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"ok":'));
      finish = () => {
        controller.enqueue(new TextEncoder().encode('true}'));
        controller.close();
      };
    },
  });
  const fetcher = vi.fn<typeof fetch>(async () => new Response(body));
  vi.stubGlobal('fetch', fetcher);
  const { releaseBoot, trackedFetch } = await import('./activity');
  releaseBoot();
  const response = await trackedFetch('/api/projects', { method: 'GET' });
  expect(fetcher).toHaveBeenCalledWith('/api/projects', { method: 'GET' });
  expect(pending()).toBe('1');
  const json = response.json();
  finish();
  expect(await json).toEqual({ ok: true });
  await vi.waitFor(() => expect(pending()).toBe('0'));
});

test('failed and bodiless requests release immediately', async () => {
  const { releaseBoot, trackResponse } = await import('./activity');
  releaseBoot();
  await expect(trackResponse(Promise.reject(new Error('offline')))).rejects.toThrow('offline');
  expect(pending()).toBe('0');
  await trackResponse(Promise.resolve(new Response(null, { status: 204 })));
  expect(pending()).toBe('0');
});
