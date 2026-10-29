import { createContext } from 'react';

/** Owners keep their existing adapters. A runtime principal never falls back to
 * owner assets when no live frame is available. Frame identity remains server-side. */
export type RuntimeRenderScope =
  | { role: 'owner' }
  | {
      role: 'runtime';
      runId?: string;
      refresh?: (expected?: { runId: string; stepId?: string }) => Promise<void>;
    };
export const RuntimeRenderScopeContext = createContext<RuntimeRenderScope>({ role: 'owner' });
