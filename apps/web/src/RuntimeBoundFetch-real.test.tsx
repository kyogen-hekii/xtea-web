// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, configure, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimePresentation } from '../../server/src/runtime-presentation';
import { ExecutionStartGuardContext, useExecutionStartGuard } from './ExecutionReturnContext';
import { RuntimeApplicationRunner, RuntimeExecutionProvider } from './RuntimeApplicationRunner';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { bindRuntimeFetch, RuntimeRetirementBarrier, setRuntimeLifetime } from './runtime-fetch';
import { ScriptLauncher } from './ScriptLauncher';

// Real runtime work (QuickJS, SQLite) can exceed testing-library's 1 s wait under suite load.
configure({ asyncUtilTimeout: 15_000 });

function locks() {
  vi.stubGlobal('navigator', {
    locks: { request: vi.fn(async (_name, _options, callback) => callback({})) },
  });
}
afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event('pagehide'));
  setRuntimeLifetime(undefined);
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

test.each(['owner', 'new runtime'] as const)(
  'a real delayed picker callback cannot send under %s after the runtime shell ends',
  async (next) => {
    locks();
    const f = executionFixture('BoundPicker');
    const edit = f.document.functions.find((fn) => fn.type === 'XF200')!;
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [edit.id] }];
    const projection = runtimePresentation(
      f.document,
      1,
      { role: 'runtime', menuGrant: 'MAIN' },
      {
        skipped: false,
        requested: [],
        prepared: [],
        diagnostics: [],
      },
    );
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith('/presentation')) return Response.json(projection);
      throw Error('a delayed picker must not send');
    });
    vi.stubGlobal('fetch', fetcher);
    setRuntimeLifetime('A'.repeat(22));
    const view = render(
      <RuntimeExecutionProvider lifetime={'A'.repeat(22)}>
        <RuntimeApplicationRunner id="project" />
      </RuntimeExecutionProvider>,
    );
    fireEvent.click(await view.findByRole('button', { name: new RegExp(edit.name) }));
    expect(view.getByLabelText('レコードを検索')).toBeTruthy();
    act(() => {
      setRuntimeLifetime(undefined);
      if (next === 'new runtime') setRuntimeLifetime('B'.repeat(22));
    });
    await act(async () => await new Promise<void>((resolve) => setTimeout(resolve, 250)));
    expect(fetcher.mock.calls.some(([input]) => String(input).includes('/picker'))).toBe(false);
  },
);

test('a launcher rechecks the retirement lifetime immediately before dispatch', async () => {
  locks();
  const f = executionFixture('BoundStart');
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  setRuntimeLifetime('A'.repeat(22));
  const scoped = bindRuntimeFetch('A'.repeat(22));
  function Harness() {
    const guard = useExecutionStartGuard();
    const [barrier] = useState(() => {
      const value = new RuntimeRetirementBarrier();
      vi.spyOn(value, 'wait').mockImplementation(async () => {
        value.close();
      });
      return value;
    });
    return (
      <ExecutionStartGuardContext.Provider value={{ ...guard, retirement: barrier, fetch: scoped }}>
        <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', fetch: scoped }}>
          <ScriptLauncher
            id="project"
            fn={f.root}
            document={f.document}
            definitionRevision={1}
            autoStart
          />
        </RuntimeRenderScopeContext.Provider>
      </ExecutionStartGuardContext.Provider>
    );
  }
  const view = render(<Harness />);
  await waitFor(() => expect(view.getByRole('alert').textContent).toContain('認証セッション'));
  expect(fetcher).not.toHaveBeenCalled();
});
