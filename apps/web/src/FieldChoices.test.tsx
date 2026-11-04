// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useFieldChoices } from './FieldChoices';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';

afterEach(cleanup);
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => (resolve = done));
  return { promise, resolve };
}
const choices = () => Response.json({ revision: 1, header: {}, details: {} });

test.each(['re-enable', 'refresh'] as const)(
  'choice %s readiness is false before effects can clear the previous value',
  async (change) => {
    const first = deferred(),
      next = deferred();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(next.promise);
    const observations: { enabled: boolean; ready: boolean; previousValue: boolean }[] = [];
    function Probe({ enabled, refresh }: { enabled: boolean; refresh: number }) {
      const result = useFieldChoices('project', 'function', refresh, enabled);
      // Record render, rather than waiting for effects: the first render with
      // old choices is precisely the dangerous enabled frame in AggregateEditor.
      observations.push({ enabled, ready: !result.pending, previousValue: !!result.value });
      return null;
    }
    const view = (enabled: boolean, refresh = 0) => (
      <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', fetch: fetcher }}>
        <Probe enabled={enabled} refresh={refresh} />
      </RuntimeRenderScopeContext.Provider>
    );
    const rendered = render(view(true));
    await act(async () => first.resolve(choices()));
    expect(observations.at(-1)).toEqual({ enabled: true, ready: true, previousValue: true });
    if (change === 're-enable') rendered.rerender(view(false));
    const start = observations.length;
    rendered.rerender(view(true, change === 'refresh' ? 1 : 0));
    expect(observations[start]).toEqual({ enabled: true, ready: false, previousValue: true });
    expect(observations.slice(start).every((item) => !item.ready)).toBe(true);
    await act(async () => next.resolve(choices()));
    expect(observations.at(-1)?.ready).toBe(true);
  },
);

test.each(['success', 'failure while pending', 'failure after success'] as const)(
  'a superseded choice response (%s) cannot alter the current generation',
  async (oldResult) => {
    const old = deferred(),
      current = deferred();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(current.promise);
    let pending = false;
    let error = '';
    let available = false;
    function Probe({ refresh }: { refresh: number }) {
      const result = useFieldChoices('project', 'function', refresh);
      pending = result.pending;
      error = result.error;
      available = !!result.value;
      return null;
    }
    const view = (refresh: number) => (
      <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', fetch: fetcher }}>
        <Probe refresh={refresh} />
      </RuntimeRenderScopeContext.Provider>
    );
    const rendered = render(view(0));
    rendered.rerender(view(1));
    if (oldResult === 'failure after success') await act(async () => current.resolve(choices()));
    await act(async () =>
      old.resolve(
        oldResult === 'success'
          ? choices()
          : Response.json({ error: 'Obsolete failure' }, { status: 503 }),
      ),
    );
    expect(error).toBe('');
    expect(pending).toBe(oldResult !== 'failure after success');
    expect(available).toBe(oldResult === 'failure after success');
    if (oldResult !== 'failure after success') await act(async () => current.resolve(choices()));
    expect(pending).toBe(false);
    expect(available).toBe(true);
    expect(error).toBe('');
  },
);
