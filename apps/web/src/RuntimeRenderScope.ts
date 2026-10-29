import { createContext, useContext } from 'react';
import { runtimeFetch } from './runtime-fetch';

/** Owners keep their existing adapters. A runtime principal never falls back to
 * owner assets when no live frame is available. Frame identity remains server-side. */
export type RuntimeRenderScope =
  | { role: 'owner' }
  | {
      role: 'runtime';
      runId?: string;
      /** The originating authenticated shell's transport, not a current-global lookup. */
      fetch?: typeof fetch;
      refresh?: (expected?: { runId: string; stepId?: string }) => Promise<void>;
    };
export const RuntimeRenderScopeContext = createContext<RuntimeRenderScope>({ role: 'owner' });

/** Owner callers keep the original transport. Runtime callers inherit their
 * shell-bound transport; fallback supports isolated, unmounted renderer tests. */
export function useRuntimeFetch(): typeof fetch {
  const scope = useContext(RuntimeRenderScopeContext);
  return scope.role === 'runtime' ? (scope.fetch ?? runtimeFetch) : runtimeFetch;
}
