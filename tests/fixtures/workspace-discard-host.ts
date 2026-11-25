import { serve } from '@hono/node-server';
import { ProjectStore } from '@xtea/storage';
import { createApp } from '../../apps/server/src/app';
import { RuntimeSessions } from '../../apps/server/src/runtime-auth';

// Test child only. No shipped entry or HTTP option enables workspace roots.
const root = process.argv[2];
const port = Number(process.argv[3]);
if (!root || !port) throw Error('Expected test project root and port');
const store = new ProjectStore(root);
store.enableSessionWorkspaceRoots();
const runtimeSessions = new RuntimeSessions(store);
await runtimeSessions.prepareRecoveryAtStartup();
const hostname = '127.0.0.1';
const app = createApp(store, [`http://${hostname}:${port}`], { runtimeSessions });
serve({ hostname, port, fetch: app.fetch });
