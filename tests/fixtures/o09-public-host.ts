import { randomUUID } from 'node:crypto';
import type { ExecutionState, ScriptParameters } from '@xtea/model';
import { createApp } from '../../apps/server/src/app';
import { RuntimeSessions } from '../../apps/server/src/runtime-auth';
import type { ProjectStore } from '../../packages/storage/src/index';

/** Use the configured host and its real /start and /reply handlers. Only login is a test bypass. */
export function o09PublicHost(store: ProjectStore, project: string) {
  if (store.sessionWorkspaceRootsEnabled) throw new Error('Expected an unconfigured store');
  const origin = 'http://localhost';
  const runtimeSessions = new RuntimeSessions(store);
  const app = createApp(store, [origin], { devSkipLogin: true, runtimeSessions });
  if (!store.sessionWorkspaceRootsEnabled)
    throw new Error('Public host did not select workspace roots');
  const headers = {
    origin,
    cookie: `xtea-runtime=${randomUUID()}`,
    'x-xtea-tab': randomUUID(),
    'content-type': 'application/json',
  };
  async function post(path: string, input: object): Promise<ExecutionState> {
    const response = await app.request(`${origin}/api/projects/${project}/execute/${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
    });
    if (response.status !== 200)
      throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    return response.json();
  }
  return {
    start: (fn: string, parameters: ScriptParameters) =>
      post(`${fn}/start`, { requestId: randomUUID(), definitionRevision: 1, parameters }),
    reply: (run: ExecutionState, input: object) => {
      if (run.status !== 'waiting' || !run.pending) throw new Error('Expected a parked run');
      return post(`runs/${run.id}/reply`, { ...input, stepId: run.pending.stepId });
    },
    closeRecovery: () => runtimeSessions.closeRecovery(),
  };
}
