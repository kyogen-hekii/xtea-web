import { assertRuntimeFetchActive, runtimeFetch } from './runtime-fetch';
import type { ExecutionState } from '@xtea/model';

/** A timed-out/externally cancelled borrowed child must not strand its parent behind a stale modal. */
export async function recoverTerminalAggregateChild(
  base: string,
  path: string,
  state?: ExecutionState,
  fetcher: typeof fetch = runtimeFetch,
): Promise<ExecutionState | undefined> {
  if (!state?.aggregateOwner || path !== '/runs/' + state.id + '/reply') return;
  try {
    const response = await fetcher(base + '/runs/' + state.id);
    assertRuntimeFetchActive(fetcher);
    if (!response.ok) return;
    const current = (await response.json()) as ExecutionState;
    assertRuntimeFetchActive(fetcher);
    if (current.id === state.id && ['completed', 'cancelled', 'failed'].includes(current.status))
      return current;
  } catch {
    /* Keep the original reply error; recovery is optional. */
  }
}
