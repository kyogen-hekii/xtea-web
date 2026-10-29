// @vitest-environment jsdom
import { StrictMode, useContext } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { ExecutionStartGuardContext, type ExecutionStartGuard } from './ExecutionReturnContext';
import { RuntimeExecutionProvider } from './RuntimeApplicationRunner';
import { setRuntimeLifetime } from './runtime-fetch';

afterEach(() => {
  cleanup();
  setRuntimeLifetime(undefined);
});

test('the runtime shell guard survives child remounts but a changed authentication lifetime aborts retirement', async () => {
  const first = 'A'.repeat(22);
  const second = 'B'.repeat(22);
  setRuntimeLifetime(first);
  let guard: ExecutionStartGuard | undefined;
  function Probe() {
    guard = useContext(ExecutionStartGuardContext);
    return null;
  }
  const view = render(
    <StrictMode>
      <RuntimeExecutionProvider lifetime={first}>
        <Probe key="first" />
      </RuntimeExecutionProvider>
    </StrictMode>,
  );
  const old = guard!;
  const owner = {};
  act(() => expect(old.begin(owner)).toBe(true));
  view.rerender(
    <StrictMode>
      <RuntimeExecutionProvider lifetime={first}>
        <Probe key="second" />
      </RuntimeExecutionProvider>
    </StrictMode>,
  );
  expect(guard!.phase).toBe('pending');
  expect(guard!.owner).toBe(owner);
  let signal: AbortSignal | undefined;
  old.retirement!.retire(async (current) => {
    signal = current;
    await new Promise<void>(() => {});
  });
  const waiting = old.retirement!.wait();
  const rejected = expect(waiting).rejects.toThrow();
  await waitFor(() => expect(signal).toBeDefined());
  act(() => setRuntimeLifetime(second));
  await rejected;
  expect(signal!.aborted).toBe(true);
  view.rerender(
    <StrictMode>
      <RuntimeExecutionProvider lifetime={second}>
        <Probe />
      </RuntimeExecutionProvider>
    </StrictMode>,
  );
  expect(guard!.phase).toBe('idle');
  await expect(guard!.retirement!.wait()).resolves.toBeUndefined();
  await expect(old.retirement!.wait()).rejects.toThrow();
});

test.each([
  { id: 'bob', project: 'one' },
  { id: 'alice', project: 'two' },
])('the barrier is replaced for $id/$project even if a lifetime label collides', async (bob) => {
  const lifetime = 'A'.repeat(22);
  const alice = { id: 'alice', project: 'one' };
  setRuntimeLifetime(lifetime, alice);
  let guard: ExecutionStartGuard | undefined;
  function Probe() {
    guard = useContext(ExecutionStartGuardContext);
    return null;
  }
  const view = render(
    <RuntimeExecutionProvider lifetime={lifetime} identity={alice}>
      <Probe />
    </RuntimeExecutionProvider>,
  );
  const old = guard!;
  act(() => expect(old.begin({})).toBe(true));
  act(() => setRuntimeLifetime(lifetime, bob));
  view.rerender(
    <RuntimeExecutionProvider lifetime={lifetime} identity={bob}>
      <Probe />
    </RuntimeExecutionProvider>,
  );
  expect(guard!.phase).toBe('idle');
  await expect(old.retirement!.wait()).rejects.toThrow();
  await expect(guard!.retirement!.wait()).resolves.toBeUndefined();
});

test('a shell cannot create a runtime lifetime from an uninstalled label', async () => {
  let guard: ExecutionStartGuard | undefined;
  function Probe() {
    guard = useContext(ExecutionStartGuardContext);
    return null;
  }
  render(
    <RuntimeExecutionProvider lifetime={'A'.repeat(22)}>
      <Probe />
    </RuntimeExecutionProvider>,
  );
  await expect(guard!.retirement!.wait()).rejects.toThrow('認証セッション');
});
